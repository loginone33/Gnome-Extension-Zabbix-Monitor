import Gtk from 'gi://Gtk';
import Adw from 'gi://Adw';
import Gio from 'gi://Gio';
import { ExtensionPreferences } from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';
import { ZabbixClient } from './zabbixApi.js';

export default class ZabbixPreferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        const settings = this.getSettings();

        const page = new Adw.PreferencesPage({
            title: 'General',
            icon_name: 'preferences-other-symbolic',
        });
        window.add(page);

        // --- Connection group ---
        const connGroup = new Adw.PreferencesGroup({ title: 'Connection' });
        page.add(connGroup);

        const urlRow = new Adw.EntryRow({ title: 'Server URL' });
        settings.bind('zabbix-url', urlRow, 'text', Gio.SettingsBindFlags.DEFAULT);
        connGroup.add(urlRow);

        const tokenRow = new Adw.PasswordEntryRow({ title: 'API Token' });
        settings.bind('api-token', tokenRow, 'text', Gio.SettingsBindFlags.DEFAULT);
        connGroup.add(tokenRow);

        const testRow = new Adw.ActionRow({
            title: 'Test Connection',
            subtitle: 'Check server reachability and token',
        });
        const testButton = new Gtk.Button({
            label: 'Test',
            valign: Gtk.Align.CENTER,
            css_classes: ['suggested-action'],
        });
        testRow.add_suffix(testButton);
        connGroup.add(testRow);

        // --- Monitoring group ---
        const monitorGroup = new Adw.PreferencesGroup({ title: 'Monitoring' });
        page.add(monitorGroup);

        const refreshRow = new Adw.SpinRow({
            title: 'Refresh interval (seconds)',
            adjustment: new Gtk.Adjustment({
                lower: 10, upper: 3600, step_increment: 5, page_increment: 30,
            }),
        });
        settings.bind('refresh-interval', refreshRow, 'value', Gio.SettingsBindFlags.DEFAULT);
        monitorGroup.add(refreshRow);

        const severities = Gtk.StringList.new([
            'All (Not classified)',
            'Information (1+)',
            'Warning (2+)',
            'Average (3+)',
            'High (4+)',
            'Disaster (5)',
        ]);
        const severityRow = new Adw.ComboRow({
            title: 'Minimum severity',
            model: severities,
        });
        settings.bind('min-severity', severityRow, 'selected', Gio.SettingsBindFlags.DEFAULT);
        monitorGroup.add(severityRow);

        const unackRow = new Adw.SwitchRow({ title: 'Only unacknowledged' });
        settings.bind('only-unacknowledged', unackRow, 'active', Gio.SettingsBindFlags.DEFAULT);
        monitorGroup.add(unackRow);

        // --- Host group filter ---
        const hostGroupRow = new Adw.EntryRow({
            title: 'Host group IDs (comma-separated)',
        });
        settings.bind('host-group-ids', hostGroupRow, 'text', Gio.SettingsBindFlags.DEFAULT);
        monitorGroup.add(hostGroupRow);

        const fetchGroupsRow = new Adw.ActionRow({
            title: 'Available host groups',
            subtitle: 'Fetch group list from server',
        });
        const fetchGroupsButton = new Gtk.Button({
            label: 'Fetch',
            valign: Gtk.Align.CENTER,
        });
        fetchGroupsRow.add_suffix(fetchGroupsButton);
        monitorGroup.add(fetchGroupsRow);

        // --- Display group ---
        const displayGroup = new Adw.PreferencesGroup({ title: 'Display' });
        page.add(displayGroup);

        const countRow = new Adw.SwitchRow({ title: 'Show count in panel' });
        settings.bind('show-count', countRow, 'active', Gio.SettingsBindFlags.DEFAULT);
        displayGroup.add(countRow);

        const tagsRow = new Adw.SwitchRow({ title: 'Show tags on problems' });
        settings.bind('show-tags', tagsRow, 'active', Gio.SettingsBindFlags.DEFAULT);
        displayGroup.add(tagsRow);

        // --- Notifications group ---
        const notifGroup = new Adw.PreferencesGroup({ title: 'Notifications' });
        page.add(notifGroup);

        const notifSwitch = new Adw.SwitchRow({ title: 'Enable notifications' });
        settings.bind('enable-notifications', notifSwitch, 'active', Gio.SettingsBindFlags.DEFAULT);
        notifGroup.add(notifSwitch);

        const cooldownRow = new Adw.SpinRow({
            title: 'Notification cooldown (seconds)',
            subtitle: 'Rate limit notifications',
            adjustment: new Gtk.Adjustment({
                lower: 10, upper: 3600, step_increment: 10, page_increment: 60,
            }),
        });
        settings.bind('notification-cooldown', cooldownRow, 'value', Gio.SettingsBindFlags.DEFAULT);
        notifGroup.add(cooldownRow);

        // --- Test connection handler ---
        testButton.connect('clicked', async () => {
            testButton.set_sensitive(false);
            testRow.set_subtitle('Connecting to Zabbix server...');

            const client = new ZabbixClient();
            const cancellable = new Gio.Cancellable();
            const url = settings.get_string('zabbix-url');
            const token = settings.get_string('api-token');

            try {
                const version = await client.getVersion(url, cancellable);
                if (token) {
                    await client.getProblems(url, token, { limit: 1 }, cancellable);
                    testRow.set_subtitle(`Connected! Zabbix API v${version} (Token valid)`);
                } else {
                    testRow.set_subtitle(`Connected! Zabbix API v${version} (No API token)`);
                }
            } catch (err) {
                testRow.set_subtitle(`Error: ${err.message}`);
            } finally {
                testButton.set_sensitive(true);
                client.destroy();
            }
        });

        // --- Fetch host groups handler ---
        fetchGroupsButton.connect('clicked', async () => {
            fetchGroupsButton.set_sensitive(false);
            fetchGroupsRow.set_subtitle('Fetching...');

            const client = new ZabbixClient();
            const cancellable = new Gio.Cancellable();
            const url = settings.get_string('zabbix-url');
            const token = settings.get_string('api-token');

            try {
                const groups = await client.getHostGroups(url, token, cancellable);
                if (Array.isArray(groups) && groups.length > 0) {
                    const list = groups.map(g => `${g.groupid}: ${g.name}`).join('\n');
                    fetchGroupsRow.set_subtitle(list);
                } else {
                    fetchGroupsRow.set_subtitle('No host groups found');
                }
            } catch (err) {
                fetchGroupsRow.set_subtitle(`Error: ${err.message}`);
            } finally {
                fetchGroupsButton.set_sensitive(true);
                client.destroy();
            }
        });
    }
}
