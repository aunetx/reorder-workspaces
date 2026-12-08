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

        if (this._settings.get_boolean('lock-last-workspace') &&
            thumbnail.metaWorkspace.index() ===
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
        if (!this._pressed)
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
        this._dropIndex = this._insertIndexAt(x);
        this._updateDropIndicator(this._dropIndex);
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
        const workspace = this._draggedThumbnail.metaWorkspace;
        const fromIndex = workspace.index();
        let toIndex = this._dropIndex;

        if (toIndex > fromIndex)
            toIndex -= 1;

        this._dragging = false;

        const box = this._thumbnailsBox;
        const thumbnails = box?._thumbnails;
        if (!thumbnails?.[toIndex]) {
            this._endDrag();
            return;
        }

        // The insertion placeholder takes part in the layout, so compute the
        // final position of every thumbnail in the layout without it, and
        // animate the difference from the current position, gap closing
        // included. The placeholder is only removed and the list reordered
        // once the slides finish, so that the layout never changes under the
        // animation, then the real thumbnail is restored under the drag actor
        const placeholderPos = box._dropPlaceholderPos;
        let placeholderShift = 0;
        if (placeholderPos !== -1) {
            const [, placeholderWidth] =
                box._dropPlaceholder.get_preferred_width(-1);
            const spacing = box.get_theme_node().get_length('spacing');
            placeholderShift = placeholderWidth + spacing;
            if (Clutter.get_default_text_direction() ===
                Clutter.TextDirection.RTL)
                placeholderShift = -placeholderShift;
        }
        const baseX = index =>
            thumbnails[index].x - (index >= placeholderPos
                ? placeholderShift : 0);
        const finalIndex = index => {
            if (toIndex > fromIndex)
                return index > fromIndex && index <= toIndex
                    ? index - 1 : index;
            return index >= toIndex && index < fromIndex ? index + 1 : index;
        };

        for (let k = 0; k < thumbnails.length; k++) {
            if (k === fromIndex)
                continue;
            const delta = baseX(finalIndex(k)) - thumbnails[k].x;
            if (delta === 0)
                continue;
            thumbnails[k].ease({
                translation_x: delta,
                duration: 250,
                mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            });

            // The active workspace border is a separate indicator actor,
            // allocated by the box on top of the active thumbnail, so slide
            // it along with it
            if (thumbnails[k].metaWorkspace.active)
                box._indicator?.ease({
                    translation_x: delta,
                    duration: 250,
                    mode: Clutter.AnimationMode.EASE_OUT_QUAD,
                });
        }

        let [finalX, finalY] =
            thumbnails[toIndex].get_transformed_position();
        if (toIndex >= placeholderPos)
            finalX -= placeholderShift;

        // The placeholder fades out while the gap it created closes
        if (placeholderPos !== -1)
            box._dropPlaceholder.ease({
                opacity: 0,
                duration: 100,
                mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            });

        this._dropAnimation = true;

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

        this._dragActor.ease({
            x: finalX,
            y: finalY,
            duration: 250,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            onComplete: () => {
                this._dropAnimation = false;

                if (box)
                    box._dropPlaceholderPos = -1;
                if (toIndex !== fromIndex) {
                    global.workspace_manager.reorder_workspace(workspace, toIndex);

                    // The thumbnails are now allocated at their final
                    // position, so the temporary translations can go
                    this._clearTranslations();

                    this._appendEmptyWorkspaceIfNeeded();
                    this._syncWorkspacesViews();
                }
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
        try {
            if (this._thumbnailsBox?._indicator && this._indicatorWasVisible)
                this._thumbnailsBox._indicator.visible = true;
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
