import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';

import {WorkspaceDragController} from './workspaceDrag.js';

export default class ReorderWorkspacesExtension extends Extension {
    enable() {
        this._settings = this.getSettings();
        this._dragController = new WorkspaceDragController(this._settings);
        this._dragController.enable();
    }

    disable() {
        this._dragController?.disable();
        this._dragController = null;
        this._settings = null;
    }
}
