import GLib from 'gi://GLib';

import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {WorkspaceDragController} from './workspaceDrag.js';

const INDICATORS_FIX_DELAY = 3;

export default class ReorderWorkspacesExtension extends Extension {
    enable() {
        this._settings = this.getSettings();
        this._dragController = new WorkspaceDragController(this._settings);
        this._dragController.enable();

        this._indicatorsFixTimeout = 0;
        this._indicatorsFixSettingsId = this._settings.connect(
            'changed::fix-workspace-indicators',
            () => this._syncIndicatorsFix());
        this._syncIndicatorsFix();
    }

    disable() {
        this._dragController?.disable();
        this._dragController = null;
        this._disconnect(this._settings, this._indicatorsFixSettingsId);
        if (this._indicatorsFixTimeout) {
            GLib.source_remove(this._indicatorsFixTimeout);
            this._indicatorsFixTimeout = 0;
        }
        this._settings = null;
    }

    _disconnect(settings, id) {
        try {
            settings?.disconnect(id);
        } catch {
            // The settings may already be gone
        }
    }

    _syncIndicatorsFix() {
        if (this._settings.get_boolean('fix-workspace-indicators')) {
            if (this._indicatorsFixTimeout)
                return;
            this._indicatorsFixTimeout = GLib.timeout_add_seconds(
                GLib.PRIORITY_DEFAULT, INDICATORS_FIX_DELAY, () => {
                    this._indicatorsFixTimeout = 0;
                    this._recalculateWorkspaceIndicators();
                    return GLib.SOURCE_REMOVE;
                });
        } else if (this._indicatorsFixTimeout) {
            GLib.source_remove(this._indicatorsFixTimeout);
            this._indicatorsFixTimeout = 0;
        }
    }

    // The workspace indicators extension sometimes loses or shrinks one of
    // its dots on login, which can only be fixed from the looking glass by
    // hand; recreate them automatically instead, a few seconds after login
    _recalculateWorkspaceIndicators() {
        try {
            const indicators =
                Main.panel.statusArea.activities.get_first_child();
            if (!indicators?._recalculateDots)
                return;
            indicators.get_children().forEach(child => child.destroy());
            indicators._recalculateDots();
            indicators.queue_relayout();
        } catch {
            // The panel layout may not be the expected one
        }
    }
}
