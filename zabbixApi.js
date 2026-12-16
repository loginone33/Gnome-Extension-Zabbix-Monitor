import Soup from 'gi://Soup';
import GLib from 'gi://GLib';
import Gio from 'gi://Gio';

export const SEVERITIES = [
    'Not classified',
    'Information',
    'Warning',
    'Average',
    'High',
    'Disaster',
];

export class ZabbixClient {
    constructor(session = null) {
        this._session = session ?? new Soup.Session();
        this._versionCache = null;
        this._versionCacheUrl = null;
    }

    async _detectVersion(url, cancellable = null) {
        if (this._versionCache && this._versionCacheUrl === url)
            return this._versionCache;

        const version = await this.request(url, null, 'apiinfo.version', {}, cancellable);
        this._versionCache = version;
        this._versionCacheUrl = url;
        return version;
    }

    _parseVersion(versionStr) {
        const parts = (versionStr || '0.0.0').split('.').map(Number);
        return { major: parts[0] || 0, minor: parts[1] || 0, patch: parts[2] || 0 };
    }

    async request(url, token, method, params, cancellable = null) {
        if (!url)
            throw new Error('Zabbix server URL is not configured.');

        const endpoint = url.trim().replace(/\/+$/, '') + '/api_jsonrpc.php';

        // Zabbix 7.2+ removed auth from body; 5.4+ supports Bearer header.
        // Only include auth in body for versions before 5.4 (no Bearer support).
        const useBodyAuth = token && !this._shouldUseBearerOnly(method);
        const payload = JSON.stringify({
            jsonrpc: '2.0',
            method,
            params,
            id: Date.now(),
            ...(useBodyAuth ? { auth: token } : {}),
        });

        const message = Soup.Message.new('POST', endpoint);
        if (!message)
            throw new Error(`Invalid Zabbix server URL: "${endpoint}"`);

        if (token)
            message.get_request_headers().append('Authorization', `Bearer ${token}`);

        message.set_request_body_from_bytes('application/json-rpc', new GLib.Bytes(payload));

        return new Promise((resolve, reject) => {
            this._session.send_and_read_async(
                message,
                GLib.PRIORITY_DEFAULT,
                cancellable,
                (session, result) => {
                    try {
                        const bytes = session.send_and_read_finish(result);
                        const status = message.get_status();
                        if (status < 200 || status >= 300) {
                            reject(new Error(`HTTP ${status}: ${message.get_reason_phrase()}`));
                            return;
                        }
                        const decoder = new TextDecoder('utf-8');
                        const data = JSON.parse(decoder.decode(bytes.get_data()));
                        if (data.error) {
                            const msg = data.error.data
                                ? `${data.error.message} (${data.error.data})`
                                : data.error.message;
                            reject(new Error(msg));
                            return;
                        }
                        resolve(data.result);
                    } catch (e) {
                        reject(e);
                    }
                }
            );
        });
    }

    _shouldUseBearerOnly(method) {
        // apiinfo.version does not need auth at all
        if (method === 'apiinfo.version') return true;
        // When we know the version is 5.4+, skip body auth (Bearer is preferred).
        // For unknown versions, still skip body auth to avoid 7.2+ "unexpected parameter" errors.
        // Bearer header is supported since 5.4 and is the only method in 7.2+.
        const ver = this._versionCache ? this._parseVersion(this._versionCache) : null;
        if (!ver) return true;
        return ver.major > 5 || (ver.major === 5 && ver.minor >= 4);
    }

    async getVersion(url, cancellable = null) {
        return this._detectVersion(url, cancellable);
    }

    async getProblems(url, token, { minSeverity = 2, onlyUnacknowledged = false, hostGroupIds = null, tags = null, limit = 250 } = {}, cancellable = null) {
        await this._detectVersion(url, cancellable);
        const ver = this._parseVersion(this._versionCache);

        const severities = [];
        for (let i = minSeverity; i <= 5; i++)
            severities.push(i);

        const params = {
            output: ['eventid', 'name', 'severity', 'clock', 'acknowledged', 'objectid'],
            selectTags: ['tag', 'value'],
            severities,
            sortfield: ['eventid'],
            sortorder: 'DESC',
            suppressed: false,
            limit,
        };

        // `recent` was removed in Zabbix 7.0 (strict param validation)
        if (ver.major < 7)
            params.recent = false;

        if (onlyUnacknowledged)
            params.acknowledged = false;

        if (hostGroupIds && hostGroupIds.length > 0)
            params.groupids = hostGroupIds;

        if (tags && tags.length > 0) {
            params.tags = tags;
            params.evaltype = 0; // AND/OR
        }

        const problems = await this.request(url, token, 'problem.get', params, cancellable);
        if (!Array.isArray(problems) || problems.length === 0)
            return [];

        const triggerIds = [...new Set(
            problems.map(p => p.objectid).filter(id => id && id !== '0')
        )];

        if (triggerIds.length > 0) {
            const triggerParams = {
                output: ['triggerid', 'priority', 'description'],
                triggerids: triggerIds,
                selectHosts: ['hostid', 'host', 'name'],
                monitored: true,
                skipDependent: true,
            };

            // selectHostGroups replaces deprecated selectGroups in 7.0+
            if (ver.major >= 7)
                triggerParams.selectHostGroups = ['groupid', 'name'];
            else
                triggerParams.selectGroups = ['groupid', 'name'];

            const triggers = await this.request(url, token, 'trigger.get', triggerParams, cancellable);

            const triggerMap = new Map();
            if (Array.isArray(triggers)) {
                for (const t of triggers) {
                    const host = t.hosts?.[0];
                    const groups = t.hostgroups || t.groups || [];
                    triggerMap.set(t.triggerid, {
                        hostname: host ? (host.name || host.host || '') : '',
                        hostGroups: groups.map(g => g.name),
                    });
                }
            }

            const activeProblems = [];
            for (const prob of problems) {
                if (prob.objectid && prob.objectid !== '0') {
                    const info = triggerMap.get(prob.objectid);
                    if (info) {
                        prob.hostname = info.hostname;
                        prob.hostGroups = info.hostGroups;
                        activeProblems.push(prob);
                    }
                } else {
                    prob.hostname = '';
                    prob.hostGroups = [];
                    activeProblems.push(prob);
                }
            }
            return activeProblems;
        }

        return problems;
    }

    async getHostGroups(url, token, cancellable = null) {
        await this._detectVersion(url, cancellable);
        const ver = this._parseVersion(this._versionCache);

        // hostgroup.get was renamed from Zabbix 6.2+; both still work in 7.x
        const method = ver.major >= 6 && ver.minor >= 2 || ver.major >= 7
            ? 'hostgroup.get'
            : 'hostgroup.get';

        return this.request(url, token, method, {
            output: ['groupid', 'name'],
            sortfield: 'name',
            with_monitored_hosts: true,
        }, cancellable);
    }

    destroy() {
        this._session.abort();
        this._versionCache = null;
        this._versionCacheUrl = null;
    }
}
