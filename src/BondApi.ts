import { Action } from './enum/Action';
import { BondPlatform } from './platform';
import { BondState } from './interface/Bond';
import { BondUri } from './BondUri';
import { CharacteristicValue } from 'homebridge';
import { Command, Device } from './interface/Device';
import { Properties } from './interface/Properties';
import { Version } from './interface/Version';
import axios, { AxiosError } from 'axios';
import axiosRetry from 'axios-retry';
import FlakeId from 'flake-idgen';
// eslint-disable-next-line @typescript-eslint/no-var-requires
const intformat = require('biguint-format');

enum HTTPMethod {
  GET = 'get',
  PUT = 'put',
  PATCH = 'patch'
}

const flakeIdGen = new FlakeId();
const DEFAULT_MAX_CONCURRENT_REQUESTS = 5;

export class BondApi {
  private bondToken: string;
  private uri: BondUri;
  private ms_between_actions?: number;
  private nextAction: Promise<void> = Promise.resolve();
  private maxConcurrentRequests: number;
  private activeRequests = 0;
  private pendingRequests: Array<() => void> = [];

  private formatAxiosError(error: AxiosError): string {
    const status = error.response?.status;
    const code = error.code ?? '';
    return `[status] ${status ?? 'N/A'} [code] ${code}`;
  }

  constructor(
    private readonly platform: BondPlatform,
    bondToken: string,
    ipAddress: string,
    ms_between_actions?: number,
    max_concurrent_requests = DEFAULT_MAX_CONCURRENT_REQUESTS) {
    this.bondToken = bondToken;
    this.uri = new BondUri(ipAddress);
    this.ms_between_actions = ms_between_actions;
    this.maxConcurrentRequests = max_concurrent_requests;

    axiosRetry(axios, {
      retries: 10,
      retryDelay: axiosRetry.exponentialDelay,
      shouldResetTimeout: true,
      retryCondition: (error) => {
        const shouldRetry = axiosRetry.isNetworkOrIdempotentRequestError(error) || error.code === 'ECONNABORTED';

        this.platform.log.debug(`Retrying: ${shouldRetry ? 'YES' : 'NO'}`, {
          url: error.config?.url,
          method: error.config?.method,
          errorCode: error.code,
          responseStatus: error.response?.status,
        });

        return shouldRetry;
      },
    });
  }

  // Bond / Device Info

  public getVersion(): Promise<Version> {
    return this.request(HTTPMethod.GET, this.uri.version());
  }

  public async getNetworkInfo(): Promise<{ip: string; mac: string} | undefined> {
    // Reading station information is optional. Do not log the raw response,
    // retry an unsupported endpoint or delay normal accessory discovery.
    try {
      const {data} = await axios.get(this.uri.station(), {
        headers: {'BOND-Token': this.bondToken},
        timeout: 2000,
        'axios-retry': {retries: 0},
      });
      return {
        ip: typeof data?.ip === 'string' ? data.ip : '',
        mac: typeof data?.mac === 'string' && /^[a-f0-9]{12}$/i.test(data.mac) ? data.mac : '',
      };
    } catch {
      return undefined;
    }
  }

  public getState(id: string): Promise<BondState> {
    return this.request(HTTPMethod.GET, this.uri.state(id));
  }

  public getDeviceIds(): Promise<string[]> {
    const req = this.request(HTTPMethod.GET, this.uri.deviceIds());
    return req.then(json => {
      if (typeof json !== 'object' || !json || Array.isArray(json) || typeof json.error === 'string') {
        throw new Error('Invalid Bond inventory');
      }
      return Object.keys(json).filter(key => key.length > 0 && !key.startsWith('_'));
    });
  }

  public getDevices(ids: string[]): Promise<Device[]> {
    const ps: Promise<Device>[] = [];
    ids.forEach(id => {
      ps.push(this.getDevice(id));
    });
    return Promise.all(ps);
  }

  private getDevice(id: string): Promise<Device> {
    const req = this.request(HTTPMethod.GET, this.uri.device(id));
    return req.then(json => {
      // Set the id since it's not included in the response
      json.id = id;
      // get the properties of the device
      return this.getProperties(id).then(properties => {
        json.properties = properties;
        if (json.commands) {
          // commands are only present on Bridge devices.
          return this.getCommands(id).then(commands => {
            json.commands = commands;
            return json;
          });
        } else {
          return json;
        }
      });
    });
  }

  async readMetadata(id: string): Promise<{name: string; location: string}> {
    const row = await this.request(HTTPMethod.GET, this.uri.device(id));
    if (typeof row?.name !== 'string' || typeof row.location !== 'string') {
      throw new Error('Bond metadata unavailable');
    }
    return {name: row.name, location: row.location};
  }

  async writeMetadata(id: string, patch: {name?: string; location?: string}) {
    await this.request(HTTPMethod.PATCH, this.uri.device(id), patch);
  }

  // Actions

  public action(device: Device, action: Action, body: unknown = {}): Promise<void> {
    const send = () => this.request(HTTPMethod.PUT, this.uri.action(device.id, action), body);
    if (!this.ms_between_actions) {
      return send();
    }
    const result = this.nextAction.then(send);
    const pause = () => new Promise<void>(resolve => setTimeout(resolve, this.ms_between_actions));
    this.nextAction = result.then(pause, pause);
    return result;
  }

  public toggleLight(device: Device): Promise<void> {
    return this.action(device, Action.ToggleLight);
  }

  public toggleUpLight(device: Device): Promise<void> {
    return this.action(device, Action.ToggleUpLight);
  }

  public toggleDownLight(device: Device): Promise<void> {
    return this.action(device, Action.ToggleDownLight);
  }

  public startDimmer(device: Device): Promise<void> {
    return this.action(device, Action.StartDimmer);
  }

  public startUpLightDimmer(device: Device): Promise<void> {
    return this.action(device, Action.StartUpLightDimmer);
  }

  public startDownLightDimmer(device: Device): Promise<void> {
    return this.action(device, Action.StartDownLightDimmer);
  }

  public startIncreasingBrightness(device: Device): Promise<void> {
    return this.action(device, Action.StartIncreasingBrightness);
  }

  public startDecreasingBrightness(device: Device): Promise<void> {
    return this.action(device, Action.StartDecreasingBrightness);
  }

  public setBrightness(device: Device, value: CharacteristicValue): Promise<void> {
    return this.action(device, Action.SetBrightness, { argument: value as number });
  }

  public setFlame(device: Device, value: CharacteristicValue): Promise<void> {
    return this.action(device, Action.SetFlame, { argument: value as number });
  }

  public turnLightOff(device: Device): Promise<void> {
    return this.action(device, Action.TurnLightOff);
  }

  // Turns a light on/off with its explicit action when the device has one,
  // falling back to the toggle action otherwise.
  public setLight(device: Device, field: Device.LightField, on: CharacteristicValue): Promise<void> {
    return this.action(device, Device.lightPowerAction(device, field, on as boolean));
  }

  public toggleFan(device: Device, on: CharacteristicValue): Promise<void> {
    const action = on as boolean ? Action.TurnOn : Action.TurnOff;
    return this.action(device, action);
  }

  public toggleDirection(device: Device): Promise<void> {
    return this.action(device, Action.ToggleDirection);
  }

  public togglePower(device: Device): Promise<void> {
    return this.action(device, Action.TogglePower);
  }

  // Sends an explicit TurnOn/TurnOff so the result doesn't depend on Bond's
  // (possibly stale) idea of the current power state.
  public setPower(device: Device, on: CharacteristicValue): Promise<void> {
    const action = on as boolean ? Action.TurnOn : Action.TurnOff;
    return this.action(device, action);
  }

  public increaseFlame(device: Device): Promise<void> {
    return this.action(device, Action.IncreaseFlame, { argument: 1 });
  }

  public decreaseFlame(device: Device): Promise<void> {
    return this.action(device, Action.DecreaseFlame, { argument: 1 });
  }

  public toggleOpen(device: Device): Promise<void> {
    return this.action(device, Action.ToggleOpen);
  }

  public open(device: Device): Promise<void> {
    return this.action(device, Action.Open);
  }

  public close(device: Device): Promise<void> {
    return this.action(device, Action.Close);
  }

  public preset(device: Device): Promise<void> {
    return this.action(device, Action.Preset);
  }

  public stop(device: Device): Promise<void> {
    return this.request(HTTPMethod.PUT, this.uri.action(device.id, Action.Stop));
  }

  public setPosition(device: Device, position: number): Promise<void> {
    return this.action(device, Action.SetPosition, { argument: position });
  }

  public setFanSpeed(device: Device, speed: CharacteristicValue): Promise<void> {
    return this.action(device, Action.SetSpeed, { argument: speed as number });
  }

  public increaseSpeed(device: Device): Promise<void> {
    return this.action(device, Action.IncreaseSpeed, { argument: 1 });
  }

  public decreaseSpeed(device: Device): Promise<void> {
    return this.action(device, Action.DecreaseSpeed, { argument: 1 });
  }

  // State

  public updateState(device: Device, state: BondState): Promise<void> {
    return this.request(HTTPMethod.PATCH, this.uri.state(device.id), state);
  }

  // PATCH: Toggle state property for a device
  public toggleState(device: Device, property: string): Promise<void> {
    return this.getState(device.id)
      .then(state => {
        if(property !== 'open' && property !== 'power' && property !== 'light' && property !== 'up_light' && property !== 'down_light') {
          throw Error(`This device does not have ${property} in it's Bond state`);
        }
        if (state[property] !== undefined) {
          const newState: BondState = {};
          newState[property] = state[property] === 1 ? 0 : 1;
          return this.updateState(device, newState);
        } else {
          throw Error(`This device does not have ${property} in it's Bond state`);
        }
      });
  }

  // Commands

  private getCommands(deviceId: string): Promise<Command[]> {
    return this.getCommandIds(deviceId).then(ids => {
      const ps: Promise<Command>[] = [];
      ids.forEach(id => {
        ps.push(this.getCommand(deviceId, id));
      });
      return Promise.all(ps);
    });
  }

  private getCommandIds(id: string): Promise<string[]> {
    const req = this.request(HTTPMethod.GET, this.uri.commands(id));
    return req.then(json => {
      if (typeof json !== 'object' || !json || Array.isArray(json) || typeof json.error === 'string') {
        throw new Error('Invalid Bond inventory');
      }
      return Object.keys(json).filter(key => key.length > 0 && !key.startsWith('_'));
    });
  }

  private getCommand(deviceId: string, commandId: string): Promise<Command> {
    return this.request(HTTPMethod.GET, this.uri.command(deviceId, commandId));
  }

  // Properties

  private getProperties(id: string): Promise<Properties> {
    return this.request(HTTPMethod.GET, this.uri.properties(id));
  }

  // Helpers

  private acquireRequestSlot(): Promise<void> {
    if (this.activeRequests < this.maxConcurrentRequests) {
      this.activeRequests++;
      return Promise.resolve();
    }

    return new Promise(resolve => {
      this.pendingRequests.push(() => {
        this.activeRequests++;
        resolve();
      });
    });
  }

  private releaseRequestSlot(): void {
    this.activeRequests--;
    const next = this.pendingRequests.shift();
    if (next) {
      next();
    }
  }

  ping(): Promise<any> {
    const uuid = intformat(flakeIdGen.next(), 'hex', { prefix: '18', padstr: '0', size: 16 }); // avoid duplicate action
    const bondUuid = uuid.substring(0, 13) + uuid.substring(15); // remove '00' used for datacenter/worker in flakeIdGen
    return axios({
      method: HTTPMethod.GET,
      url: this.uri.deviceIds(),
      headers: {
        'BOND-Token': this.bondToken,
        'Bond-UUID': bondUuid,
      },
      timeout: 2000,
    });
  }

  private request(method: HTTPMethod, uri: string, body: unknown = {}): Promise<any> {
    const bodyStr = JSON.stringify(body);
    const uuid = intformat(flakeIdGen.next(), 'hex', { prefix: '18', padstr: '0', size: 16 }); // avoid duplicate action
    const bondUuid = uuid.substring(0, 13) + uuid.substring(15); // remove '00' used for datacenter/worker in flakeIdGen

    if (bodyStr !== '{}') {
      this.platform.log.debug(`Request (${bondUuid}) [${method} ${uri}] - body: ${bodyStr}`);
    } else {
      this.platform.log.debug(`Request (${bondUuid}) [${method} ${uri}]`);
    }

    return this.acquireRequestSlot()
      .then(() => axios({
        method,
        url: uri,
        headers: {
          'BOND-Token': this.bondToken,
          'Bond-UUID': bondUuid,
        },
        data: body,
        timeout: 10000,
      }))
      .then(response => {
        this.platform.log.debug(`Response (${bondUuid}) [${method} ${uri}] - ${JSON.stringify(response.data)}`);
        return response.data;
      })
      .catch((error: Error | AxiosError) => {
        const status = axios.isAxiosError(error) ? error.response?.status : undefined;
        const message = status ? `Bond returned HTTP ${status}` : 'Bond request failed';
        if (status === 401) {
          this.platform.log.error('Unauthorized. Check the token configured for the Bond bridge.');
        } else {
          const detail = axios.isAxiosError(error) ? this.formatAxiosError(error) : message;
          this.platform.log.error(`A request error occurred: ${detail}`);
        }
        if (method !== HTTPMethod.GET) {
          throw new Error(message);
        }
      })
      .finally(() => {
        this.releaseRequestSlot();
      });
  }
}
