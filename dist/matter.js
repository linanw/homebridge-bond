"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.BondMatter = void 0;
exports.endpoints = endpoints;
const node_crypto_1 = require("node:crypto");
const matterLabel_1 = require("./matterLabel");
const loadMetadata = require("../lib/load.cjs");
const Device_1 = require("./interface/Device");
const DeviceType_1 = require("./enum/DeviceType");
const settings_1 = require("./settings");
function endpoints(api, d, initial, send, read) {
    const result = [];
    const has = (action) => d.actions.includes(action);
    function add(key, suffix, deviceType, state, handlers) {
        const serial = d.uniqueId + '-' + key;
        result.push({ state, accessory: { UUID: api.uuid.generate(serial), displayName: (0, matterLabel_1.matterLabel)(Device_1.Device.displayName(d).trim() + suffix),
                deviceType, serialNumber: serial, manufacturer: 'Bond', model: d.type, context: { bondId: d.bondId },
                clusters: state(initial), handlers } });
    }
    function binary(key, suffix, prefix, light) {
        const on = 'Turn' + prefix + 'On', off = 'Turn' + prefix + 'Off';
        if (!has(on) || !has(off)) {
            return;
        }
        add(key, suffix, light ? api.deviceTypes.OnOffLight : api.deviceTypes.OnOffOutlet, (s) => s[key] === undefined ? {} : { onOff: { onOff: s[key] === 1 } }, { onOff: { on: () => send(on), off: () => send(off), toggle: async () => {
                    const value = (await read())[key];
                    if (value !== 0 && value !== 1) {
                        throw new Error('Unknown Bond power state');
                    }
                    await send(value ? off : on);
                } } });
    }
    if (d.type === DeviceType_1.DeviceType.CeilingFan && Device_1.Device.hasOffOn(d)) {
        const max = d.properties.max_speed || 0;
        if (max > 0 && has('SetSpeed')) {
            const percent = (s) => s.power === 0 ? 0 : Math.round(100 * (s.speed || 1) / max);
            const mode = (s) => Math.ceil(percent(s) * 3 / 100);
            const setPercent = async (value) => {
                if (!Number.isFinite(value) || value < 0 || value > 100) {
                    throw new Error('Invalid fan percentage');
                }
                const s = await read();
                if (!value) {
                    if (s.power !== 0) {
                        await send('TurnOff');
                    }
                    return;
                }
                const speed = Math.max(1, Math.round(max * value / 100));
                if (!s.power || s.speed !== speed) {
                    await send('SetSpeed', speed);
                }
            };
            add('fan', '', api.deviceTypes.Fan, s => ({ fanControl: { fanModeSequence: 0, fanMode: mode(s),
                    percentCurrent: percent(s), percentSetting: percent(s) } }), { fanControl: {
                    percentSettingChange: async ({ percentSetting }) => {
                        if (percentSetting !== null) {
                            await setPercent(percentSetting);
                        }
                    },
                    fanModeChange: async ({ fanMode }) => {
                        if (fanMode < 0 || fanMode > 4) {
                            throw new Error('Unsupported fan mode');
                        }
                        const s = await read();
                        if (fanMode === 4) {
                            if (!s.power) {
                                await send('TurnOn');
                            }
                        }
                        else if (mode(s) !== fanMode) {
                            await setPercent(fanMode * 100 / 3);
                        }
                    },
                } });
        }
        else {
            binary('power', '', '', false);
        }
        if (has('TurnUpLightOn') || has('TurnDownLightOn')) {
            binary('up_light', ' Up Light', 'UpLight', true);
            binary('down_light', ' Down Light', 'DownLight', true);
        }
        else {
            binary('light', ' Light', 'Light', true);
        }
    }
    else if (d.type === DeviceType_1.DeviceType.Generic) {
        binary('power', '', '', false);
    }
    else if (d.type === DeviceType_1.DeviceType.Light) {
        binary('light', '', 'Light', true);
    }
    else if (d.type === DeviceType_1.DeviceType.Shades && has('Open') && has('Close') && (has('Stop') || has('Hold'))) {
        const positional = has('SetPosition');
        const server = api.deviceRequirements.WindowCovering.WindowCoveringServer;
        const type = api.deviceTypes.WindowCovering.with(positional ? server.with('Lift', 'PositionAwareLift') : server.with('Lift'));
        add('shade', '', type, s => {
            const pos = s.position === undefined ? undefined : Device_1.Device.MSisAwning(d) ? 100 - s.position : s.position;
            const positions = positional && pos !== undefined ?
                { currentPositionLiftPercent100ths: pos * 100, targetPositionLiftPercent100ths: pos * 100 } : {};
            return { windowCovering: { type: 0, configStatus: { operational: true, liftPositionAware: positional }, ...positions } };
        }, { windowCovering: { upOrOpen: () => send('Open'), downOrClose: () => send('Close'),
                stopMotion: () => send(has('Stop') ? 'Stop' : 'Hold'),
                ...(positional ? { goToLiftPercentage: async ({ liftPercent100thsValue }) => {
                        const pos = Math.round(liftPercent100thsValue / 100);
                        await send('SetPosition', Device_1.Device.MSisAwning(d) ? 100 - pos : pos);
                    } } : {}) } });
    }
    return result;
}
class BondMatter {
    constructor(platform) {
        this.platform = platform;
        this.cached = new Map();
        this.listeners = new Map();
    }
    restore(a) {
        this.cached.set(a.UUID, a);
    }
    changed(bond, id, patch) {
        var _a;
        (_a = this.listeners.get(bond.uniqueDeviceId(id))) === null || _a === void 0 ? void 0 : _a(patch);
    }
    async discover(bond) {
        var _a, _b, _c, _d, _e, _f, _g;
        const api = this.platform.api.matter;
        if (!api || !((_a = bond.version) === null || _a === void 0 ? void 0 : _a.bondid)) {
            return;
        }
        // Only prune after a successful authoritative inventory, including across restarts.
        const ids = (await bond.api.getDeviceIds()).filter(id => { var _a; return !((_a = bond.config.hide_device_ids) === null || _a === void 0 ? void 0 : _a.includes(id)); });
        const devices = await bond.api.getDevices(ids);
        const keep = new Set();
        const currentDevices = new Set(devices.map(d => bond.uniqueDeviceId(d.id)));
        for (const d of devices) {
            d.bondId = bond.version.bondid;
            d.uniqueId = bond.uniqueDeviceId(d.id);
            const read = async () => {
                const s = await bond.api.getState(d.id);
                if (!s) {
                    throw new Error('Bond state unavailable');
                }
                return s;
            };
            let state = await read();
            const list = endpoints(api, d, state, (a, value) => bond.api.action(d, a, value === undefined ? {} : { argument: value }), read);
            if (!list.length) {
                continue;
            }
            // One HAP accessory and one Bond metadata record can back several Matter
            // controls. Expose the editor on the primary endpoint only.
            const primary = list[0].accessory;
            primary.context.metadataIdentity = d.uniqueId;
            const { attachFanControl, attachMetadata, preserveBridgedIdentity } = await loadMetadata();
            for (const { accessory } of list) {
                attachFanControl(accessory);
                // Composed endpoints can be rebuilt when reattached to the restored
                // cache. Carry over the previous bridged identity through the rebuild.
                const restored = await api.getAccessoryState(accessory.UUID, 'bridgedDeviceBasicInformation');
                const previous = (_c = (_b = this.cached.get(accessory.UUID)) === null || _b === void 0 ? void 0 : _b.context.bridgedUniqueId) !== null && _c !== void 0 ? _c : restored === null || restored === void 0 ? void 0 : restored.uniqueId;
                const uniqueId = typeof previous === 'string' && previous.length && Buffer.byteLength(previous) <= 32 ? previous :
                    (0, node_crypto_1.createHash)('sha256').update('bond/' + accessory.serialNumber).digest('hex').slice(0, 32);
                accessory.context.bridgedUniqueId = uniqueId;
                preserveBridgedIdentity(accessory, uniqueId);
            }
            const metadata = await attachMetadata(primary, {
                directory: this.platform.api.user.storagePath(), identity: d.uniqueId,
                initial: { name: d.name, location: d.location }, locations: devices.map(row => row.location),
                read: () => bond.api.readMetadata(d.id),
                write: (patch) => bond.api.writeMetadata(d.id, patch),
                observed: (name, location) => this.platform.updateCachedMetadata(d.uniqueId, name, location),
                update: (key, attrs) => api.updateAccessoryState(primary.UUID, key, attrs),
                label: matterLabel_1.matterLabel,
                warn: () => this.platform.log.warn('Bond metadata refresh failed for %s', d.uniqueId),
            });
            await api.registerPlatformAccessories(settings_1.PLUGIN_NAME, settings_1.PLATFORM_NAME, list.map(e => e.accessory));
            let closed = false;
            this.platform.api.on('shutdown', () => {
                closed = true;
                metadata.stop();
            });
            let serial = Promise.resolve();
            const publishState = (patch) => {
                state = { ...state, ...patch };
                const snapshot = state;
                serial = serial.then(async () => {
                    for (const e of list) {
                        for (const [cluster, attrs] of Object.entries(e.state(snapshot))) {
                            await api.updateAccessoryState(e.accessory.UUID, cluster, attrs);
                        }
                    }
                }).catch(() => this.platform.log.warn('Could not sync a Bond Matter state update'));
            };
            this.listeners.set(d.uniqueId, publishState);
            // Registration resolves before the composed endpoint is attached. A generic
            // restored endpoint cannot receive metadata, and cached state can be stale.
            const deadline = Date.now() + 10000;
            while (!closed) {
                const cluster = await api.getAccessoryState(primary.UUID, 'matterDeskPluginMetadata');
                const identities = await Promise.all(list.map(async ({ accessory }) => { var _a; return ((_a = (await api.getAccessoryState(accessory.UUID, 'bridgedDeviceBasicInformation'))) === null || _a === void 0 ? void 0 : _a.uniqueId) === accessory.context.bridgedUniqueId; }));
                if (((_d = cluster === null || cluster === void 0 ? void 0 : cluster.state) === null || _d === void 0 ? void 0 : _d.identity) === d.uniqueId && identities.every(Boolean)) {
                    break;
                }
                if (Date.now() >= deadline) {
                    throw new Error('Timed out attaching Bond Matter endpoints');
                }
                await new Promise(resolve => setTimeout(resolve, 50));
            }
            if (closed) {
                return;
            }
            await metadata.start();
            publishState(state);
            for (const e of list) {
                keep.add(e.accessory.UUID);
            }
        }
        const stale = [...this.cached.values()].filter(a => a.context.bondId === bond.version.bondid && !keep.has(a.UUID));
        if (stale.length) {
            await api.unregisterPlatformAccessories(settings_1.PLUGIN_NAME, settings_1.PLATFORM_NAME, stale);
            const { retireMetadata } = await loadMetadata();
            const removed = new Set();
            const legacySerial = /^([a-zA-Z0-9_-]+)-(?:fan|shade|power|light|up_light|down_light)$/;
            for (const accessory of stale) {
                // Earlier versions retained the same source identity in the serial number.
                const identity = (_e = accessory.context.metadataIdentity) !== null && _e !== void 0 ? _e : (_g = (_f = accessory.serialNumber) === null || _f === void 0 ? void 0 : _f.match(legacySerial)) === null || _g === void 0 ? void 0 : _g[1];
                if (typeof identity === 'string' && !currentDevices.has(identity)) {
                    removed.add(identity);
                }
                this.cached.delete(accessory.UUID);
            }
            for (const identity of removed) {
                retireMetadata(this.platform.api.user.storagePath(), identity);
            }
        }
        this.platform.log.info('Registered %d Bond Matter endpoints', keep.size);
    }
}
exports.BondMatter = BondMatter;
