import Clutter from 'gi://Clutter';
import Meta from 'gi://Meta';
import St from 'gi://St';

import * as DND from 'resource:///org/gnome/shell/ui/dnd.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {ThumbnailsBox} from 'resource:///org/gnome/shell/ui/workspaceThumbnail.js';


const DEFAULT_DRAG_THRESHOLD = 8;
const DEFAULT_BACKDROP_OPACITY = 0.3;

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
        this._dragActorWidth = 0;
        this._dragActorHeight = 0;
        this._dropIndex = -1;
        this._blockedClonePress = false;
        this._grabOffsetX = 0;
        this._grabOffsetY = 0;
        this._dragFrame = null;
        this._frameBorder = 0;
        this._indicatorWasVisible = false;
    }

    enable() {
        this._blockWindowDragAndDrop();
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
        this._unblockWindowDragAndDrop();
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

    _blockWindowDragAndDrop() {
        const proto = ThumbnailsBox.prototype;

        this._originalHandleDragOver = proto.handleDragOver;
        proto.handleDragOver = function (source, actor, x, y, time) {
            if (source?.metaWindow)
                return DND.DragMotionResult.CONTINUE;
            return this._originalHandleDragOver.call(this, source, actor, x, y, time);
        };

        this._originalAcceptDrop = proto.acceptDrop;
        proto.acceptDrop = function (source, actor, x, y, time) {
            if (source?.metaWindow)
                return false;
            return this._originalAcceptDrop.call(this, source, actor, x, y, time);
        };
    }

    _unblockWindowDragAndDrop() {
        const proto = ThumbnailsBox.prototype;
        if (this._originalHandleDragOver) {
            proto.handleDragOver = this._originalHandleDragOver;
            this._originalHandleDragOver = null;
        }
        if (this._originalAcceptDrop) {
            proto.acceptDrop = this._originalAcceptDrop;
            this._originalAcceptDrop = null;
        }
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
        if (this._pressed || this._dragging)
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
            this._dragFrame?.set_position(
                this._dragActor.x - this._frameBorder,
                this._dragActor.y - this._frameBorder);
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

        const [trueWidth, trueHeight] = this._draggedThumbnail.get_transformed_size();

        // Backdrop and accent border behind the dragged thumbnail, so that
        // it stands out from the strip. Use the exact background the
        // thumbnail resolves to (color and alpha), so that themes and
        // blur-my-shell overrides are respected; the backdrop opacity
        // setting increases it relatively, up to fully opaque
        const themeNode = this._draggedThumbnail.get_theme_node();
        const background = themeNode.get_background_color();
        const radius = themeNode.get_border_radius(St.Corner.TOPLEFT);

        let backdropBoost = 0;
        try {
            backdropBoost = this._settings.get_double('backdrop-opacity');
        } catch (e) {
            console.warn(`reorder-workspaces: failed to read backdrop-opacity: ${e}`);
            backdropBoost = DEFAULT_BACKDROP_OPACITY;
        }
        const baseAlpha = background.alpha / 255;
        const backdropAlpha = backdropBoost >= 0
            ? baseAlpha + (1 - baseAlpha) * backdropBoost
            : baseAlpha * (1 + backdropBoost);

        let frameStyle = `border: 3px solid -st-accent-color;` +
            `border-radius: ${radius}px;`;
        if (backdropAlpha > 0) {
            const color = background.alpha > 0
                ? background
                : {red: 0, green: 0, blue: 0};
            frameStyle += `background-color: rgba(${color.red}, ` +
                `${color.green}, ${color.blue}, ${backdropAlpha.toFixed(3)});`;
        }
        this._dragFrame = new St.Widget({style: frameStyle, reactive: false});
        Main.uiGroup.add_child(this._dragFrame);
        this._frameBorder = this._dragFrame.get_theme_node()
            .get_border_width(St.Side.TOP);
        this._dragFrame.set_size(
            this._draggedThumbnail.width + 2 * this._frameBorder,
            this._draggedThumbnail.height + 2 * this._frameBorder);

        // The workspace is moved, not copied: hide the original thumbnail
        // while keeping its allocated slot in the strip. The clone keeps its
        // own paint opacity, so this does not affect the dragged actor
        try {
            this._draggedThumbnail.opacity = 0;
        } catch {
            // The thumbnail may have been destroyed meanwhile
        }

        // The active workspace border is a separate indicator actor, painted
        // by the box on top of the thumbnail slot, so hide it while the
        // active workspace itself is dragged
        try {
            this._indicatorWasVisible =
                !!this._thumbnailsBox._indicator?.visible &&
                this._draggedThumbnail.metaWorkspace.active;
            if (this._indicatorWasVisible)
                this._thumbnailsBox._indicator.visible = false;
        } catch {
            // The indicator may be gone
        }

        this._dragActor = new Clutter.Clone({source: this._draggedThumbnail});
        this._dragActor.reactive = false;

        // A clone maps the source allocation onto its own allocation, which
        // defaults to the source preferred size; WorkspaceThumbnail requests
        // the porthole size, so force the real thumbnail size explicitly
        this._dragActor.set_size(
            this._draggedThumbnail.width, this._draggedThumbnail.height);
        Main.uiGroup.add_child(this._dragActor);
        this._dragActorWidth = this._draggedThumbnail.width;
        this._dragActorHeight = this._draggedThumbnail.height;

        // Keep the cursor at the same place on the thumbnail as when the
        // drag started
        const [thumbX, thumbY] = this._draggedThumbnail.get_transformed_position();
        this._grabOffsetX = this._pressPosition[0] - thumbX;
        this._grabOffsetY = this._pressPosition[1] - thumbY;
        this._dragActor.set_position(
            this._pressPosition[0] - this._grabOffsetX,
            this._pressPosition[1] - this._grabOffsetY);
        this._dragFrame.set_position(
            this._dragActor.x - this._frameBorder,
            this._dragActor.y - this._frameBorder);

        console.info(`reorder-workspaces: drag start, ` +
            `thumbnail ${this._draggedThumbnail.width}x${this._draggedThumbnail.height}, ` +
            `transformed ${trueWidth}x${trueHeight}, ` +
            `drag actor ${this._dragActor.width}x${this._dragActor.height}, ` +
            `background rgba(${background.red}, ${background.green}, ` +
            `${background.blue}, ${(background.alpha / 255).toFixed(3)}), ` +
            `backdrop boost ${backdropBoost.toFixed(2)}, ` +
            `backdrop alpha ${backdropAlpha.toFixed(3)}, ` +
            `style ${frameStyle}`);

        this._updateDropIndicator(this._dropIndex);
    }

    _finishDrag() {
        const workspace = this._draggedThumbnail.metaWorkspace;
        const fromIndex = workspace.index();
        let toIndex = this._dropIndex;

        this._endDrag();

        if (toIndex > fromIndex)
            toIndex -= 1;
        if (toIndex !== fromIndex) {
            global.workspace_manager.reorder_workspace(workspace, toIndex);
            this._appendEmptyWorkspaceIfNeeded();
            this._syncWorkspacesViews();
        }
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
        if (!this._dragging) {
            this._resetPressState();
            return;
        }
        this._endDrag();
    }

    _endDrag() {
        try {
            if (this._draggedThumbnail)
                this._draggedThumbnail.opacity = 255;
        } catch {
            // The thumbnail may have been destroyed meanwhile
        }

        try {
            if (this._thumbnailsBox?._indicator && this._indicatorWasVisible)
                this._thumbnailsBox._indicator.visible = true;
        } catch {
            // The indicator may be gone
        }
        this._indicatorWasVisible = false;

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
        this._dragFrame = null;
        this._frameBorder = 0;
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
