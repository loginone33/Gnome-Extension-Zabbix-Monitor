import GObject from 'gi://GObject';
import Clutter from 'gi://Clutter';
import St from 'gi://St';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Pango from 'gi://Pango';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import { SEVERITIES } from './zabbixApi.js';

function formatTime(epochSeconds) {
    if (!epochSeconds) return '';
    const date = GLib.DateTime.new_from_unix_local(epochSeconds);
    return date ? date.format('%H:%M') : '';
}

function formatDuration(epochSeconds) {
    if (!epochSeconds) return '';
    const now = GLib.DateTime.new_now_local();
    const then = GLib.DateTime.new_from_unix_local(epochSeconds);
    if (!now || !then) return '';

    const diffSec = Math.floor(now.to_unix() - then.to_unix());
    if (diffSec < 0) return '';

    const days = Math.floor(diffSec / 86400);
    const hours = Math.floor((diffSec % 86400) / 3600);
    const minutes = Math.floor((diffSec % 3600) / 60);

    if (days > 0) return `${days}d ${hours}h`;
    if (hours > 0) return `${hours}h ${minutes}m`;
    return `${minutes}m`;
}

export const ZabbixIndicator = GObject.registerClass(
class ZabbixIndicator extends PanelMenu.Button {
    _init(extension) {
        super._init(0.0, 'Zabbix Monitor');
        this._extension = extension;
        this._currentSevClass = null;

        const box = new St.BoxLayout({
            style_class: 'panel-status-indicators-box zabbix-panel-box',
            y_align: Clutter.ActorAlign.CENTER,
        });

        this._icon = new St.Icon({
            icon_name: 'network-server-symbolic',
            style_class: 'system-status-icon zabbix-panel-icon',
        });
        box.add_child(this._icon);

        this._countLabel = new St.Label({
            text: '',
            y_align: Clutter.ActorAlign.CENTER,
            style_class: 'zabbix-count-label',
        });
        box.add_child(this._countLabel);

        this.add_child(box);
        this._buildMenu();
    }

    _buildMenu() {
        this._headerItem = new PopupMenu.PopupMenuItem('Zabbix: Checking...', {
            reactive: false,
            style_class: 'zabbix-menu-header',
        });
        this.menu.addMenuItem(this._headerItem);

        this._versionItem = new PopupMenu.PopupMenuItem('', {
            reactive: false,
            style_class: 'zabbix-version-item',
        });
        this._versionItem.visible = false;
        this.menu.addMenuItem(this._versionItem);

        this._problemsSection = new PopupMenu.PopupMenuSection();
        this.menu.addMenuItem(this._problemsSection);

        this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());

        const refreshItem = new PopupMenu.PopupImageMenuItem('Refresh now', 'view-refresh-symbolic');
        refreshItem.connect('activate', () => this._extension.refresh());
        this.menu.addMenuItem(refreshItem);

        const openWebItem = new PopupMenu.PopupImageMenuItem('Open Zabbix Web', 'web-browser-symbolic');
        openWebItem.connect('activate', () => {
            const url = this._extension.settings.get_string('zabbix-url')?.trim();
            if (url) Gio.AppInfo.launch_default_for_uri_async(url, null, null, null);
        });
        this.menu.addMenuItem(openWebItem);

        const settingsItem = new PopupMenu.PopupImageMenuItem('Settings', 'emblem-system-symbolic');
        settingsItem.connect('activate', () => this._extension.openPreferences());
        this.menu.addMenuItem(settingsItem);
    }

    setVersion(versionStr) {
        if (versionStr) {
            this._versionItem.label.set_text(`Zabbix API v${versionStr}`);
            this._versionItem.visible = true;
        } else {
            this._versionItem.visible = false;
        }
    }

    _setSeverityClass(className) {
        if (this._currentSevClass === className) return;
        if (this._currentSevClass)
            this._icon.remove_style_class_name(this._currentSevClass);
        if (className)
            this._icon.add_style_class_name(className);
        this._currentSevClass = className;
    }

    updateStatus(problems, error = null) {
        this._problemsSection.removeAll();

        if (error) {
            this._icon.icon_name = 'dialog-warning-symbolic';
            this._setSeverityClass('zabbix-icon-error');
            this._countLabel.set_text('!');
            this._headerItem.label.set_text(`Error: ${error.message}`);

            const errItem = new PopupMenu.PopupMenuItem(error.message, {
                reactive: false,
                style_class: 'zabbix-empty-item',
            });
            this._problemsSection.addMenuItem(errItem);
            return;
        }

        const showCount = this._extension.settings.get_boolean('show-count');
        const count = problems.length;

        const now = GLib.DateTime.new_now_local();
        const timeStr = now.format('%H:%M:%S');
        this._headerItem.label.set_text(`Active problems: ${count} (${timeStr})`);

        if (count === 0) {
            this._icon.icon_name = 'emblem-ok-symbolic';
            this._setSeverityClass('zabbix-icon-ok');
            this._countLabel.set_text(showCount ? '0' : '');

            const okItem = new PopupMenu.PopupMenuItem('No active problems', {
                reactive: false,
                style_class: 'zabbix-empty-item',
            });
            this._problemsSection.addMenuItem(okItem);
            return;
        }

        let maxSev = 0;
        for (const p of problems) {
            const s = parseInt(p.severity, 10);
            if (s > maxSev) maxSev = s;
        }

        this._icon.icon_name = 'dialog-warning-symbolic';
        this._setSeverityClass(`zabbix-icon-sev-${maxSev}`);
        this._countLabel.set_text(showCount ? `${count}` : '');

        const baseUrl = this._extension.settings.get_string('zabbix-url')?.trim().replace(/\/+$/, '');
        const showTags = this._extension.settings.get_boolean('show-tags');
        const maxDisplay = 25;
        const displayList = problems.slice(0, maxDisplay);

        for (const prob of displayList) {
            const sevNum = parseInt(prob.severity, 10) || 0;
            const sevName = SEVERITIES[sevNum] || SEVERITIES[0];
            const clock = parseInt(prob.clock, 10);
            const duration = formatDuration(clock);
            const timeStr = formatTime(clock);

            const item = new PopupMenu.PopupBaseMenuItem({
                activate: true,
                style_class: `zabbix-problem-item zabbix-item-sev-${sevNum}`,
            });

            const contentBox = new St.BoxLayout({ x_expand: true });
            if ('orientation' in contentBox)
                contentBox.orientation = Clutter.Orientation.VERTICAL;
            else
                contentBox.vertical = true;

            const titleBox = new St.BoxLayout({
                x_expand: true,
                y_align: Clutter.ActorAlign.CENTER,
            });

            const badge = new St.Label({
                text: `[${sevName.toUpperCase()}]`,
                style_class: `zabbix-badge zabbix-badge-sev-${sevNum}`,
                y_align: Clutter.ActorAlign.CENTER,
            });
            titleBox.add_child(badge);

            const nameLabel = new St.Label({
                text: prob.name,
                style_class: 'zabbix-problem-name',
                x_expand: true,
                y_align: Clutter.ActorAlign.CENTER,
            });
            nameLabel.clutter_text.ellipsize = Pango.EllipsizeMode.END;
            titleBox.add_child(nameLabel);

            contentBox.add_child(titleBox);

            const metaBox = new St.BoxLayout({
                style_class: 'zabbix-meta-box',
                y_align: Clutter.ActorAlign.CENTER,
            });

            if (prob.hostname) {
                metaBox.add_child(new St.Label({
                    text: prob.hostname,
                    style_class: 'zabbix-host-label',
                }));
                metaBox.add_child(new St.Label({
                    text: ' • ',
                    style_class: 'zabbix-dot-label',
                }));
            }

            const metaParts = [timeStr];
            if (duration) metaParts.push(duration);
            if (prob.acknowledged === '1') metaParts.push('Ack');

            metaBox.add_child(new St.Label({
                text: metaParts.join(' • '),
                style_class: 'zabbix-time-label',
            }));

            contentBox.add_child(metaBox);

            if (showTags && prob.tags && prob.tags.length > 0) {
                const tagBox = new St.BoxLayout({
                    style_class: 'zabbix-tag-box',
                });
                const maxTags = 3;
                const visibleTags = prob.tags.slice(0, maxTags);
                for (const tag of visibleTags) {
                    const text = tag.value ? `${tag.tag}: ${tag.value}` : tag.tag;
                    tagBox.add_child(new St.Label({
                        text,
                        style_class: 'zabbix-tag',
                    }));
                }
                if (prob.tags.length > maxTags) {
                    tagBox.add_child(new St.Label({
                        text: `+${prob.tags.length - maxTags}`,
                        style_class: 'zabbix-tag zabbix-tag-more',
                    }));
                }
                contentBox.add_child(tagBox);
            }

            item.add_child(contentBox);

            item.connect('activate', () => {
                if (baseUrl) {
                    const eventId = prob.eventid || '';
                    const targetUrl = eventId
                        ? `${baseUrl}/tr_events.php?triggerid=${prob.objectid}&eventid=${eventId}`
                        : `${baseUrl}/zabbix.php?action=problem.view`;
                    Gio.AppInfo.launch_default_for_uri_async(targetUrl, null, null, null);
                }
            });

            this._problemsSection.addMenuItem(item);
        }

        if (problems.length > maxDisplay) {
            const moreCount = problems.length - maxDisplay;
            const moreItem = new PopupMenu.PopupMenuItem(`...and ${moreCount} more in Zabbix`, {
                style_class: 'zabbix-more-item',
            });
            moreItem.connect('activate', () => {
                if (baseUrl)
                    Gio.AppInfo.launch_default_for_uri_async(`${baseUrl}/zabbix.php?action=problem.view`, null, null, null);
            });
            this._problemsSection.addMenuItem(moreItem);
        }
    }

    destroy() {
        this._extension = null;
        super.destroy();
    }
});
