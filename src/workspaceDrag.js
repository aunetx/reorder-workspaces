import Clutter from 'gi://Clutter';
import Meta from 'gi://Meta';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';


const DEFAULT_DRAG_THRESHOLD = 8;

export class WorkspaceDragController {
    constructor(settings) {
        this._settings = settings;
        this._thumbnailsBox = null;
        this._overviewSignalIds = [];
        this._boxSignalIds = [];
        this._pressed = false;
        this._dragging = false;
        this._pressPosition = null;
        this._draggedThumbnail = null;
        this._dragActor = null;
        this._dropIndex = -1;
        this._blockedClonePress = false;
        this._grabOffsetX = 0;
        this._grabOffsetY = 0;
        this._dragBackdrop = null;
        this._dragFrame = null;
        this._frameOffset = 0;
        this._indicatorWasVisible = false;
        this._dropAnimation = false;
    }

    enable() {
        this._overviewSignalIds.push(
            Main.overview.connect('showing', () => this._connectToThumbnailsBox()),
            Main.overview.connect('hiding', () => this._cancelDrag()));
        this._connectToThumbnailsBox();
    }

    disable() {
        this._cancelDrag();
        this._overviewSignalIds.forEach(id => this._disconnect(Main.overview, id));
        this._overviewSignalIds = [];
        this._disconnectFromThumbnailsBox();
        this._settings = null;
    }

    _disconnect(actor, id) {
        try {
            actor.disconnect(id);
        } catch {
            // The actor may already be gone
        }
    }

    _connectToThumbnailsBox() {
        if (this._thumbnailsBox)
            return;

        const box = Main.overview._overview?.controls?._thumbnailsBox;
        if (!box || !Array.isArray(box._thumbnails))
            return;

        this._thumbnailsBox = box;
        this._boxSignalIds.push(box.connect('captured-event',
            (actor, event) => this._onCapturedEvent(event)));
    }

    _disconnectFromThumbnailsBox() {
        this._boxSignalIds.forEach(id => this._disconnect(this._thumbnailsBox, id));
        this._boxSignalIds = [];
        this._thumbnailsBox = null;
    }

    _onCapturedEvent(event) {
        switch (event.type()) {
            case Clutter.EventType.BUTTON_PRESS:
                return this._onButtonPress(event);
            case Clutter.EventType.MOTION:
                return this._onMotion(event);
            case Clutter.EventType.BUTTON_RELEASE:
                return this._onButtonRelease(event);
            case Clutter.EventType.SCROLL:
            case Clutter.EventType.TOUCH_BEGIN:
            case Clutter.EventType.TOUCH_UPDATE:
            case Clutter.EventType.TOUCH_END:
                return this._dragging ? Clutter.EVENT_STOP : Clutter.EVENT_PROPAGATE;
            default:
                return Clutter.EVENT_PROPAGATE;
        }
    }

    _onButtonPress(event) {
        if (this._pressed || this._dragging || this._dropAnimation)
            return Clutter.EVENT_PROPAGATE;

        if (event.get_button() !== Clutter.BUTTON_PRIMARY)
            return Clutter.EVENT_PROPAGATE;

        const box = this._thumbnailsBox;
        const thumbnails = box?._thumbnails;
        if (!box?.mapped || !thumbnails || thumbnails.length < 2)
            return Clutter.EVENT_PROPAGATE;

        const [stageX, stageY] = event.get_coords();
        const [ok, localX, localY] = box.transform_stage_point(stageX, stageY);
        if (!ok || localX < 0 || localX > box.width || localY < 0 || localY > box.height)
            return Clutter.EVENT_PROPAGATE;

        const thumbnail = this._thumbnailAt(localX);
        if (!thumbnail)
            return Clutter.EVENT_PROPAGATE;

        // The last workspace is the trailing one, which the shell manages:
        // never let it be dragged
        if (thumbnail.metaWorkspace.index() ===
            global.workspace_manager.n_workspaces - 1)
            return Clutter.EVENT_PROPAGATE;

        this._pressed = true;
        this._pressPosition = [stageX, stageY];
        this._draggedThumbnail = thumbnail;

        // Swallow presses on window clones so that they cannot be dragged
        // away; the workspace drag takes over, and simple clicks are handled
        // on release
        if (this._isOverWindowClone(thumbnail, stageX, stageY)) {
            this._blockedClonePress = true;
            return Clutter.EVENT_STOP;
        }

        return Clutter.EVENT_PROPAGATE;
    }

    _onMotion(event) {
        if (!this._pressed || this._dropAnimation)
            return Clutter.EVENT_PROPAGATE;

        if (!this._dragging) {
            const [x, y] = event.get_coords();
            const [pressX, pressY] = this._pressPosition;
            const threshold = this._getDndThreshold();
            if (Math.abs(x - pressX) < threshold && Math.abs(y - pressY) < threshold)
                return Clutter.EVENT_PROPAGATE;
            this._startDrag();
        }

        this._onDragMotion(event);
        return Clutter.EVENT_STOP;
    }

    _onDragMotion(event) {
        const [x, y] = event.get_coords();
        if (this._dragActor) {
            this._dragActor.set_position(
                x - this._grabOffsetX,
                y - this._grabOffsetY);
            this._dragBackdrop?.set_position(
                this._dragActor.x, this._dragActor.y);
            this._dragFrame?.set_position(
                this._dragActor.x - this._frameOffset,
                this._dragActor.y - this._frameOffset);
        }
        if (this._liveReorder)
            this._visualReorderAt(x);
        else {
            this._dropIndex = this._insertIndexAt(x);
            this._updateDropIndicator(this._dropIndex);
        }
    }

    _visualReorderAt(stageX) {
        const box = this._thumbnailsBox;
        const thumbnails = box._thumbnails;
        const currentIndex = thumbnails.indexOf(this._draggedThumbnail);
        if (currentIndex === -1)
            return;

        let index = this._insertIndexAt(stageX);
        if (index > currentIndex)
            index -= 1;

        // The trailing workspace stays at the end
        index = Math.max(0, Math.min(index, thumbnails.length - 2));

        if (index !== currentIndex) {
            const oldX = new Map(thumbnails.map(
                thumbnail => [thumbnail, thumbnail.x]));
            const oldIndicatorX = box._indicator?.x;

            // Reorder the strip only: the workspaces themselves are
            // reordered on drop, so that the overview does not change
            // while dragging
            thumbnails.splice(currentIndex, 1);
            thumbnails.splice(index, 0, this._draggedThumbnail);

            // The splice alone is invisible to clutter: queue a relayout,
            // then force it now, so that the new allocations are known
            // immediately
            box.queue_relayout();
            box.allocate(box.allocation);

            // The shell draws the border at the active workspace's index
            // slot, which does not follow the strip reordering: keep it
            // over the active thumbnail itself
            const indicator = box._indicator;
            const active = thumbnails.find(t => t.metaWorkspace.active);
            if (indicator && active) {
                const node = indicator.get_theme_node();
                const fullBorder = side =>
                    node.get_padding(side) + node.get_border_width(side);
                indicator.allocate(new Clutter.ActorBox({
                    x1: active.x - fullBorder(St.Side.LEFT),
                    y1: active.y - fullBorder(St.Side.TOP),
                    x2: active.x + active.width + fullBorder(St.Side.RIGHT),
                    y2: active.y + active.height + fullBorder(St.Side.BOTTOM),
                }));
            }

            // Slide the thumbnails from their previous positions to their
            // new ones, instead of letting them jump
            for (const thumbnail of thumbnails) {
                const x = oldX.get(thumbnail);
                if (x === undefined)
                    continue;
                const shift = x - thumbnail.x;
                if (shift === 0)
                    continue;
                thumbnail.remove_all_transitions();
                thumbnail.translation_x = shift;
                thumbnail.ease({
                    translation_x: 0,
                    duration: 150,
                    mode: Clutter.AnimationMode.EASE_OUT_QUAD,
                });
            }

            // The active workspace border is allocated on top of the
            // active thumbnail, so slide it along with it
            if (indicator && oldIndicatorX !== undefined &&
                oldIndicatorX !== indicator.x) {
                indicator.remove_all_transitions();
                indicator.translation_x = oldIndicatorX - indicator.x;
                indicator.ease({
                    translation_x: 0,
                    duration: 150,
                    mode: Clutter.AnimationMode.EASE_OUT_QUAD,
                });
            }
        }

        // The drop will reorder the workspaces to this very slot
        this._dropIndex = thumbnails.indexOf(this._draggedThumbnail);
    }

    _onButtonRelease(event) {
        if (!this._pressed)
            return Clutter.EVENT_PROPAGATE;

        if (!this._dragging) {
            const blocked = this._blockedClonePress;
            const thumbnail = this._draggedThumbnail;
            const [stageX, stageY] = event.get_coords();
            this._resetPressState();

            if (blocked) {
                // The press was swallowed, so activate the workspace here
                // when it was a simple click, like the shell would have
                const box = this._thumbnailsBox;
                const [ok, localX, localY] = box
                    ? box.transform_stage_point(stageX, stageY)
                    : [false, 0, 0];
                if (ok && localX >= 0 && localX <= box.width &&
                    localY >= 0 && localY <= box.height)
                    thumbnail?.activate(event.get_time());
                return Clutter.EVENT_STOP;
            }

            return Clutter.EVENT_PROPAGATE;
        }

        this._finishDrag();
        return Clutter.EVENT_STOP;
    }

    _startDrag() {
        this._dragging = true;
        this._dropIndex = this._draggedThumbnail.metaWorkspace.index();

        // With the insertion indicator disabled, the strip is reordered
        // while dragging instead, so the mode is fixed for the whole drag
        this._liveReorder =
            !this._settings.get_boolean('show-placeholder');

        // Backdrop behind the dragged thumbnail, so that it stands out from
        // the strip. Use the background color the thumbnail resolves to, so
        // that themes and blur-my-shell overrides are respected, and the
        // backdrop opacity setting for its opacity
        const themeNode = this._draggedThumbnail.get_theme_node();
        const background = themeNode.get_background_color();
        // Match the thumbnail rounded corners, which may differ per corner
        const radii = [
            themeNode.get_border_radius(St.Corner.TOPLEFT),
            themeNode.get_border_radius(St.Corner.TOPRIGHT),
            themeNode.get_border_radius(St.Corner.BOTTOMRIGHT),
            themeNode.get_border_radius(St.Corner.BOTTOMLEFT),
        ];
        const backdropOpacity = this._settings.get_double('backdrop-opacity');

        // The active workspace border is a separate indicator actor, painted
        // by the box on top of the thumbnail slot; hide it and take over its
        // style, so that the border follows the dragged thumbnail
        this._frameOffset = 0;
        const isActive = this._draggedThumbnail.metaWorkspace.active;
        try {
            this._indicatorWasVisible = isActive &&
                !!this._thumbnailsBox._indicator?.visible;
            if (this._indicatorWasVisible)
                this._thumbnailsBox._indicator.visible = false;
        } catch {
            // The indicator may be gone
        }

        // The backdrop is a separate actor from the active workspace border,
        // so that it can fade in and out on its own, while the border keeps
        // its opacity to blend with the real indicator
        if (backdropOpacity > 0) {
            const color = background.alpha > 0
                ? background
                : {red: 0, green: 0, blue: 0};
            // Match the thumbnail rounded corners, which may differ per
            // corner
            this._dragBackdrop = new St.Widget({
                reactive: false,
                opacity: 0,
                style: `border-radius: ${radii.join('px ')}px;` +
                    `background-color: rgba(${color.red}, ` +
                    `${color.green}, ${color.blue}, ` +
                    `${backdropOpacity.toFixed(3)});`,
            });
            Main.uiGroup.add_child(this._dragBackdrop);
            this._dragBackdrop.set_size(
                this._draggedThumbnail.width,
                this._draggedThumbnail.height);
            this._fade(this._dragBackdrop, 255);
        }

        // The workspace is moved, not copied: hide the original thumbnail
        // while keeping its allocated slot in the strip. The clone keeps its
        // own paint opacity, so this does not affect the dragged actor
        try {
            this._draggedThumbnail.opacity = 0;
        } catch {
            // The thumbnail may have been destroyed meanwhile
        }

        this._dragActor = new Clutter.Clone({source: this._draggedThumbnail});
        this._dragActor.reactive = false;

        // A clone maps the source allocation onto its own allocation, which
        // defaults to the source preferred size; WorkspaceThumbnail requests
        // the porthole size, so force the real thumbnail size explicitly
        this._dragActor.set_size(
            this._draggedThumbnail.width, this._draggedThumbnail.height);
        Main.uiGroup.add_child(this._dragActor);

        // Keep the cursor at the same place on the thumbnail as when the
        // drag started
        const [thumbX, thumbY] = this._draggedThumbnail.get_transformed_position();
        this._grabOffsetX = this._pressPosition[0] - thumbX;
        this._grabOffsetY = this._pressPosition[1] - thumbY;
        this._dragActor.set_position(
            this._pressPosition[0] - this._grabOffsetX,
            this._pressPosition[1] - this._grabOffsetY);
        this._dragBackdrop?.set_position(
            this._dragActor.x, this._dragActor.y);

        // The paint order is backdrop below, dragged thumbnail in the
        // middle, and the active border above: like the box paints the real
        // indicator over the thumbnail, so that the window clones inside the
        // dragged thumbnail do not cover the rounded inner border corners
        if (isActive) {
            this._dragFrame = new St.Widget({
                reactive: false,
                opacity: 0,
                style_class: 'workspace-thumbnail-indicator',
            });
            Main.uiGroup.add_child(this._dragFrame);
            this._fade(this._dragFrame, 255);

            // The indicator style surrounds the thumbnail with its padding
            // and border, like the box allocates it
            const indicatorNode = this._dragFrame.get_theme_node();
            this._frameOffset = indicatorNode.get_padding(St.Side.TOP) +
                indicatorNode.get_border_width(St.Side.TOP);
            this._dragFrame.set_size(
                this._draggedThumbnail.width + 2 * this._frameOffset,
                this._draggedThumbnail.height + 2 * this._frameOffset);
            this._dragFrame.set_position(
                this._dragActor.x - this._frameOffset,
                this._dragActor.y - this._frameOffset);
        }

        this._updateDropIndicator(this._dropIndex);
    }

    _finishDrag() {
        if (this._dropAnimation)
            return;

        // The drop animation takes over from here: any motion must not
        // start a new drag before the cleanup has run, or the actors of
        // the first animation would be orphaned
        this._pressed = false;

        const workspace = this._draggedThumbnail.metaWorkspace;
        const manager = global.workspace_manager;
        const fromIndex = workspace.index();
        const hasWindows = ws =>
            ws.list_windows().some(w => !w.is_on_all_workspaces());

        // The workspace may have been destroyed meanwhile, for example by
        // the shell pruning the empty dynamic ones
        if (fromIndex < 0 || fromIndex >= manager.n_workspaces) {
            this._endDrag();
            return;
        }

        let toIndex = this._dropIndex;

        // An insertion index needs converting to a position; the strip
        // reordering mode already tracks the position directly
        if (!this._liveReorder && toIndex > fromIndex)
            toIndex -= 1;
        toIndex = Math.max(0, Math.min(toIndex, manager.n_workspaces - 1));

        // The shell prunes the empty workspaces that do not sit right
        // after the last non-empty one, so dropping an empty dynamic
        // workspace anywhere else would get it destroyed mid-animation;
        // treat those drops as no-ops instead
        if (Meta.prefs_get_dynamic_workspaces() && !hasWindows(workspace)) {
            const order = [];
            for (let i = 0; i < manager.n_workspaces; i++)
                order.push(manager.get_workspace_by_index(i));
            order.splice(fromIndex, 1);
            order.splice(toIndex, 0, workspace);
            let lastNonEmpty = -1;
            order.forEach((ws, index) => {
                if (hasWindows(ws))
                    lastNonEmpty = index;
            });
            if (toIndex !== lastNonEmpty + 1)
                toIndex = fromIndex;
        }

        this._dragging = false;

        const box = this._thumbnailsBox;
        if (!box?._thumbnails?.[toIndex]) {
            this._endDrag();
            return;
        }

        const placeholderWasShown = box._dropPlaceholderPos !== -1;
        const indicator = box._indicator;
        const indicatorWasVisible = !!indicator?.visible;
        const [indicatorX] = indicatorWasVisible
            ? indicator.get_transformed_position() : [0];

        this._dropAnimation = true;

        // The list is reordered right away, and the box reallocated
        // synchronously, so that every thumbnail lands on its final
        // allocation before anything is animated. The visuals from before
        // the reordering are then kept with temporary translations, which
        // are animated back to zero. Nothing changes under the animation,
        // so its end cannot be out of sync with the layout anymore
        const oldX = new Map(box._thumbnails.map(
            thumbnail => [thumbnail, thumbnail.x]));

        box._dropPlaceholderPos = -1;
        if (toIndex !== fromIndex)
            manager.reorder_workspace(workspace, toIndex);

        // The shell keeps a single empty dynamic workspace, right after
        // the last non-empty one, and destroys the others; restoring that
        // order ourselves avoids having workspaces destroyed under the
        // drop animation, which would leave stale references and broken
        // layouts behind
        if (Meta.prefs_get_dynamic_workspaces()) {
            const active = manager.get_active_workspace();
            let empty = hasWindows(workspace) ? null : workspace;
            for (let i = manager.n_workspaces - 1; i >= 0; i--) {
                const ws = manager.get_workspace_by_index(i);
                if (ws === empty || hasWindows(ws))
                    continue;
                if (empty === null)
                    empty = ws;
                else if (ws !== active)
                    manager.remove_workspace(ws,
                        global.display.get_current_time());
            }
            if (empty) {
                let lastNonEmpty = -1;
                for (let i = 0; i < manager.n_workspaces; i++) {
                    if (hasWindows(manager.get_workspace_by_index(i)))
                        lastNonEmpty = i;
                }
                const index = Math.min(lastNonEmpty + 1,
                    manager.n_workspaces - 1);
                if (empty.index() >= 0 && empty.index() !== index)
                    manager.reorder_workspace(empty, index);
            } else {
                this._appendEmptyWorkspaceIfNeeded();
            }
        }

        if (toIndex !== fromIndex || placeholderWasShown) {
            // The reordering only queued a relayout; force it now, so that
            // the final allocations are known immediately
            box.allocate(box.allocation);
        }
        this._syncWorkspacesViews();

        // The dragged thumbnail is the one landing on the drop slot: find
        // it back in the reordered list, as its index may have changed
        // when the empty workspaces were moved back in place
        const dragged = box._thumbnails.find(
            thumbnail => thumbnail.metaWorkspace === workspace);
        if (!dragged) {
            this._dropAnimation = false;
            this._endDrag();
            return;
        }
        const [finalX, finalY] = dragged.get_transformed_position();

        const slide = actor => actor.ease({
            translation_x: 0,
            duration: 250,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
        });

        // Shift the thumbnails back to where they were before the
        // reordering, then animate the shifts to zero, gap closing included
        for (const thumbnail of box._thumbnails) {
            const x = oldX.get(thumbnail);
            if (x === undefined)
                continue;
            const shift = x - thumbnail.x;
            if (shift === 0)
                continue;
            thumbnail.translation_x = shift;
            slide(thumbnail);
        }

        // The active workspace border is allocated by the box on top of the
        // active thumbnail, so slide it along with it
        if (indicatorWasVisible) {
            const shift =
                indicatorX - indicator.get_transformed_position()[0];
            if (shift !== 0) {
                indicator.translation_x = shift;
                slide(indicator);
            }
        }

        // The placeholder fades out while the gap it created closes
        if (placeholderWasShown)
            box._dropPlaceholder.ease({
                opacity: 0,
                duration: 100,
                mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            });

        // The backdrop fades out, from the dragged state back to the hidden
        // list one, while still following the drag actor to its slot; the
        // active workspace border does not fade, so that it blends with the
        // real indicator when the drag actor is removed
        this._fade(this._dragBackdrop, 0);
        this._dragBackdrop?.ease({
            x: finalX,
            y: finalY,
            duration: 250,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
        });
        this._dragFrame?.ease({
            // The frame wraps the drag actor with its border, so it targets
            // the same slot offset by that border
            x: finalX - this._frameOffset,
            y: finalY - this._frameOffset,
            duration: 250,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
        });

        // The clone keeps the drag actor visible above the whole overview,
        // as the real thumbnail would be clipped or painted under the
        // workspaces display; it lands exactly on the final allocation of
        // the real thumbnail, which is restored underneath on completion
        this._dragActor.ease({
            x: finalX,
            y: finalY,
            duration: 250,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            onComplete: () => {
                this._dropAnimation = false;

                // The allocations are already final, so the translations
                // can go without any visual change
                this._clearTranslations();
                this._endDrag();
            },
        });
    }

    _fade(actor, opacity) {
        if (!actor)
            return;

        // Implicit transitions are skipped for actors that are not mapped
        // yet, which would snap the opacity, so wait for the map instead
        const ease = () => actor.ease({
            opacity,
            duration: 100,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
        });
        if (actor.is_mapped())
            ease();
        else
            actor.connect('map', () => {
                if (actor.get_parent())
                    ease();
            });
    }

    _syncWorkspacesViews() {
        // The main view scales the workspaces from their index distance to
        // the active one, which is only recomputed when the scroll
        // adjustment changes; reordering the workspaces around the active
        // one does not move it, so force the scale resync here
        const views = Main.overview._overview?.controls?._workspacesDisplay
            ?._workspacesViews;
        views?.forEach(view => view?._updateWorkspacesState?.());
    }

    _appendEmptyWorkspaceIfNeeded() {
        const workspaceManager = global.workspace_manager;
        if (!Meta.prefs_get_dynamic_workspaces())
            return;

        // Dynamic workspaces always keep an empty one at the end, which
        // reordering does not trigger on its own
        const last = workspaceManager.get_workspace_by_index(
            workspaceManager.n_workspaces - 1);
        if (last?.list_windows().length > 0)
            workspaceManager.append_new_workspace(
                false, global.display.get_current_time());
    }

    _cancelDrag() {
        if (this._dropAnimation) {
            this._dragActor?.remove_all_transitions();
            this._dragBackdrop?.remove_all_transitions();
            this._dragFrame?.remove_all_transitions();
            this._dropAnimation = false;
            this._clearTranslations();
        }
        if (!this._dragging && !this._dragActor &&
            !this._dragBackdrop && !this._dragFrame) {
            this._resetPressState();
            return;
        }
        this._endDrag();
    }

    _clearTranslations() {
        const box = this._thumbnailsBox;

        box?._thumbnails?.forEach(thumbnail => {
            thumbnail.remove_all_transitions();
            thumbnail.translation_x = 0;
        });

        const indicator = box?._indicator;
        if (indicator) {
            indicator.remove_all_transitions();
            indicator.translation_x = 0;
        }
    }

    _endDrag() {
        // Restore the thumbnail order the shell expects, in case the strip
        // was only reordered visually during the drag
        try {
            const box = this._thumbnailsBox;
            if (box?._thumbnails) {
                box._thumbnails.sort((a, b) =>
                    a.metaWorkspace.index() - b.metaWorkspace.index());
                box.queue_relayout();
            }
        } catch {
            // The box may be gone
        }

        try {
            const indicator = this._thumbnailsBox?._indicator;
            if (indicator && this._indicatorWasVisible) {
                indicator.visible = true;

                // Force the rounded corners to be repainted, working
                // around the rendering artifacts left by the reallocation
                // while the indicator was hidden; do it again right before
                // the next redraw, once the reallocation is done
                const repaint = () => {
                    indicator.queue_redraw();
                    this._thumbnailsBox?.queue_redraw();
                };
                repaint();
                Meta.later_add(Meta.LaterType.BEFORE_REDRAW, repaint);
            }
        } catch {
            // The indicator may be gone
        }
        this._indicatorWasVisible = false;

        try {
            if (this._draggedThumbnail) {
                this._draggedThumbnail.opacity = 255;

                // Force the corners to be repainted, working around the
                // rendering artifacts left on the rounded corners by the
                // drag and drop
                this._draggedThumbnail.queue_redraw();
                this._thumbnailsBox?.queue_redraw();
            }
        } catch {
            // The thumbnail may have been destroyed meanwhile
        }

        if (this._dragBackdrop) {
            this._dragBackdrop.destroy();
            this._dragBackdrop = null;
        }

        if (this._dragFrame) {
            this._dragFrame.destroy();
            this._dragFrame = null;
        }

        if (this._dragActor) {
            this._dragActor.destroy();
            this._dragActor = null;
        }

        const box = this._thumbnailsBox;
        if (box) {
            box._dropPlaceholderPos = -1;
            if (box._dropPlaceholder) {
                box._dropPlaceholder.remove_all_transitions();
                box._dropPlaceholder.opacity = 255;
            }
            box.queue_relayout();
        }

        this._resetPressState();
    }

    _resetPressState() {
        this._pressed = false;
        this._dragging = false;
        this._pressPosition = null;
        this._draggedThumbnail = null;
        this._dropIndex = -1;
        this._blockedClonePress = false;
        this._grabOffsetX = 0;
        this._grabOffsetY = 0;
        this._dragBackdrop = null;
        this._dragFrame = null;
        this._frameOffset = 0;
        this._indicatorWasVisible = false;
        this._liveReorder = false;
        this._dropAnimation = false;
    }

    _getDndThreshold() {
        // Mimic the default drag and drop behaviour by using the same
        // system threshold as the shell
        try {
            const threshold = Clutter.Settings.get_default().dnd_drag_threshold;
            return threshold > 0 ? threshold : DEFAULT_DRAG_THRESHOLD;
        } catch {
            return DEFAULT_DRAG_THRESHOLD;
        }
    }

    _thumbnailAt(localX) {
        const thumbnails = this._thumbnailsBox._thumbnails;

        const thumbnail = thumbnails.find(t =>
            localX >= t.x && localX <= t.x + t.width);
        if (thumbnail)
            return thumbnail;

        // Fall back to the nearest thumbnail, so that a drag can start
        // anywhere in the strip
        let nearest = null;
        let bestDistance = Infinity;
        for (const t of thumbnails) {
            const distance = Math.abs(localX - (t.x + t.width / 2));
            if (distance < bestDistance) {
                bestDistance = distance;
                nearest = t;
            }
        }
        return nearest;
    }

    _isOverWindowClone(thumbnail, stageX, stageY) {
        return (thumbnail._windows ?? []).some(clone => {
            const [x, y] = clone.get_transformed_position();
            return stageX >= x && stageX <= x + clone.width &&
                stageY >= y && stageY <= y + clone.height;
        });
    }

    _insertIndexAt(stageX) {
        const box = this._thumbnailsBox;
        const [ok, localX] = box.transform_stage_point(stageX, 0);
        if (!ok)
            return this._dropIndex;

        const rtl = Clutter.get_default_text_direction() === Clutter.TextDirection.RTL;
        const thumbnails = box._thumbnails;
        const x = Math.min(Math.max(localX, 0), box.width);

        let index = 0;
        for (const thumbnail of thumbnails) {
            const center = thumbnail.x + thumbnail.width / 2;
            if (rtl ? x < center : x > center)
                index++;
        }
        return index;
    }

    _updateDropIndicator(index) {
        const box = this._thumbnailsBox;

        // The box only renders the placeholder between two thumbnails:
        // asking for a position after the last one would leave it visible
        // at a stale allocation, so clamp it to the last slot instead
        index = Math.min(index, box._thumbnails.length - 1);

        // Hide the indicator when the drop would not move the workspace,
        // that is when it stays inside or right after its own thumbnail
        const fromIndex = this._draggedThumbnail?.metaWorkspace.index();
        if (fromIndex !== undefined && (index === fromIndex || index === fromIndex + 1))
            index = -1;

        if (!this._settings.get_boolean('show-placeholder')) {
            box._dropPlaceholderPos = -1;
            return;
        }
        if (box._dropPlaceholderPos === index)
            return;
        box._dropPlaceholderPos = index;
        box.queue_relayout();
    }
}
