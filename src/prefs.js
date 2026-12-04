import Adw from 'gi://Adw';
import Gio from 'gi://Gio';
import {ExtensionPreferences, gettext as _} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';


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

        const opacity = Adw.SpinRow.new_with_range(0, 255, 5);
        opacity.title = _('Dragged backdrop opacity');
        opacity.subtitle = _('Relative increase of the backdrop opacity, from the themed value (0) to fully opaque (255)');
        settings.bind('backdrop-opacity', opacity, 'value', Gio.SettingsBindFlags.DEFAULT);

        const lockLast = new Adw.SwitchRow({
            title: _('Lock the last workspace'),
            subtitle: _('Prevent the trailing workspace from being dragged'),
        });
        settings.bind('lock-last-workspace', lockLast, 'active', Gio.SettingsBindFlags.DEFAULT);

        group.add(showIndicator);
        group.add(opacity);
        group.add(lockLast);
        page.add(group);
        window.add(page);
    }
}
