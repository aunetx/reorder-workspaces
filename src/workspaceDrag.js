import Clutter from 'gi://Clutter';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';


const DRAGGED_OPACITY = 120;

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
        this._dropIndex = -1;
        this._shellClickAction = null;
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
        if (this._pressed || this._dragging)
            return Clutter.EVENT_PROPAGATE;

        if (event.get_button() !== Clutter.BUTTON_PRIMARY)
            return Clutter.EVENT_PROPAGATE;

        const box = this._thumbnailsBox;
        const thumbnails = box?._thumbnails;
        if (!box?.mapped || !thumbnails || thumbnails.length < 2)
            return Clutter.EVENT_PROPAGATE;

        const [ok, localX, localY] = box.transform_stage_point(...event.get_coords());
        const thumbnail = ok ? this._thumbnailAt(localX, localY) : null;
        if (!thumbnail)
            return Clutter.EVENT_PROPAGATE;

        this._pressed = true;
        this._pressPosition = event.get_coords();
        this._draggedThumbnail = thumbnail;
        return Clutter.EVENT_PROPAGATE;
    }

    _onMotion(event) {
        if (!this._pressed)
            return Clutter.EVENT_PROPAGATE;

        if (!this._dragging) {
            const [x, y] = event.get_coords();
            const [pressX, pressY] = this._pressPosition;
            const threshold = this._settings.get_int('drag-threshold');
            if (Math.abs(x - pressX) < threshold && Math.abs(y - pressY) < threshold)
                return Clutter.EVENT_PROPAGATE;
            this._startDrag();
        }

        this._onDragMotion(event);
        return Clutter.EVENT_STOP;
    }

    _onDragMotion(event) {
        const [x] = event.get_coords();
        this._dropIndex = this._insertIndexAt(x);
        this._updateDropIndicator(this._dropIndex);
    }

    _onButtonRelease(event) {
        if (!this._pressed)
            return Clutter.EVENT_PROPAGATE;

        if (!this._dragging) {
            this._resetPressState();
            return Clutter.EVENT_PROPAGATE;
        }

        this._finishDrag();
        return Clutter.EVENT_STOP;
    }

    _startDrag() {
        this._dragging = true;
        this._dropIndex = this._draggedThumbnail.metaWorkspace.index();

        this._shellClickAction = this._thumbnailsBox.get_actions()
            .find(action => action instanceof Clutter.ClickAction) ?? null;
        if (this._shellClickAction)
            this._shellClickAction.enabled = false;

        this._draggedThumbnail.opacity = DRAGGED_OPACITY;
        this._updateDropIndicator(this._dropIndex);
    }

    _finishDrag() {
        const workspace = this._draggedThumbnail.metaWorkspace;
        const fromIndex = workspace.index();
        let toIndex = this._dropIndex;

        this._endDrag();

        if (toIndex > fromIndex)
            toIndex -= 1;
        if (toIndex !== fromIndex)
            global.workspace_manager.reorder_workspace(workspace, toIndex);
    }

    _cancelDrag() {
        if (!this._dragging) {
            this._resetPressState();
            return;
        }
        this._endDrag();
    }

    _endDrag() {
        if (this._draggedThumbnail)
            this._draggedThumbnail.opacity = 255;

        const box = this._thumbnailsBox;
        if (box) {
            box._dropPlaceholderPos = -1;
            box.queue_relayout();
        }

        if (this._shellClickAction) {
            this._shellClickAction.enabled = true;
            this._shellClickAction = null;
        }

        this._resetPressState();
    }

    _resetPressState() {
        this._pressed = false;
        this._dragging = false;
        this._pressPosition = null;
        this._draggedThumbnail = null;
        this._dropIndex = -1;
    }

    _thumbnailAt(localX, localY) {
        return this._thumbnailsBox._thumbnails.find(thumbnail =>
            localX >= thumbnail.x && localX <= thumbnail.x + thumbnail.width &&
            localY >= thumbnail.y && localY <= thumbnail.y + thumbnail.height) ?? null;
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
