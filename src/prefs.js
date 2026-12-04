import Adw from 'gi://Adw';
import Gio from 'gi://Gio';
import {gettext as _} from 'resource:///org/gnome/shell/Extensions/js/extensions/prefs.js';

import {ExtensionPreferences} from 'resource:///org/gnome/shell/Extensions/js/extensions/prefs.js';


export default class ReorderWorkspacesPreferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        const settings = this.getSettings();

        const page = new Adw.PreferencesPage();
        const group = new Adw.PreferencesGroup({
            title: _('General'),
            description: _('Reorder workspaces by dragging the thumbnails at the top of the overview.'),
        });

        const showIndicator = new Adw.SwitchRow({
            title: _('Show insertion indicator'),
            subtitle: _('Highlight where the dragged workspace will be moved'),
        });
        settings.bind('show-placeholder', showIndicator, 'active', Gio.SettingsBindFlags.DEFAULT);

        const threshold = Adw.SpinRow.new_with_range(1, 64, 1);
        threshold.title = _('Drag threshold');
        threshold.subtitle = _('Distance in pixels before a press becomes a drag');
        settings.bind('drag-threshold', threshold, 'value', Gio.SettingsBindFlags.DEFAULT);

        group.add(showIndicator);
        group.add(threshold);
        page.add(group);
        window.add(page);
    }
}
