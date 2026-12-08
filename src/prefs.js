import Adw from 'gi://Adw';
import Gio from 'gi://Gio';
import Gtk from 'gi://Gtk';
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

        const opacityRow = new Adw.ActionRow({title: _('Dragged backdrop opacity')});
        const opacityDefault = settings.get_default_value('backdrop-opacity').get_double();
        const opacityAdjustment = Gtk.Adjustment.new(opacityDefault, 0, 1, 0.05, 0.1, 0);
        const opacityScale = new Gtk.Scale({
            orientation: Gtk.Orientation.HORIZONTAL,
            adjustment: opacityAdjustment,
            digits: 2,
            hexpand: true,
            width_request: 240,
            valign: Gtk.Align.CENTER,
        });
        settings.bind('backdrop-opacity', opacityAdjustment, 'value',
            Gio.SettingsBindFlags.DEFAULT);
        opacityScale.add_mark(opacityDefault, Gtk.PositionType.TOP, _('Default'));
        opacityRow.add_suffix(opacityScale);

        const lockLast = new Adw.SwitchRow({
            title: _('Lock the last workspace'),
            subtitle: _('Prevent the trailing workspace from being dragged'),
        });
        settings.bind('lock-last-workspace', lockLast, 'active', Gio.SettingsBindFlags.DEFAULT);

        const fixIndicators = new Adw.SwitchRow({
            title: _('Fix the workspace indicators after login'),
            subtitle: _('Recreate the workspace indicator dots a few seconds after login, as they sometimes break'),
        });
        settings.bind('fix-workspace-indicators', fixIndicators, 'active', Gio.SettingsBindFlags.DEFAULT);

        group.add(showIndicator);
        group.add(opacityRow);
        group.add(lockLast);
        group.add(fixIndicators);
        page.add(group);
        window.add(page);
    }
}
