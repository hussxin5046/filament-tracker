import { z } from 'zod';
import type { Config } from './config';

/**
 * Reading stock and the queue from Wrkbench, signed in as an ordinary member.
 *
 * It insists on a member with the Viewer role: the server refuses every change a viewer tries to make, so nothing
 * here (or anything that takes this account's password from the settings file) can alter the workshop's records.
 */

const workspaces = z.array(z.object({ id: z.string(), name: z.string(), role: z.string() }));
const items = z.array(z.object({ id: z.string(), name: z.string(), quantity: z.number(), minQuantity: z.number(), unitId: z.string().nullable(), fields: z.record(z.string(), z.unknown()).nullable() }));
const measures = z.array(z.object({ id: z.string(), name: z.string() }));
const attachments = z.array(z.object({ id: z.string(), name: z.string(), machineId: z.string().nullable(), slots: z.array(z.object({ position: z.number(), itemId: z.string().nullable() })) }));
const queues = z.array(z.object({ machine: z.object({ name: z.string() }).nullable(), jobs: z.array(z.object({ name: z.string(), status: z.string(), remainingHours: z.number() })) }));

export class Wrkbench {
  private token: string | null = null;
  private workspaceId: string | null = null;

  constructor(private readonly account: NonNullable<Config['wrkbench']>, private readonly fetcher: typeof fetch = fetch) {}

  private async request(route: string, init: RequestInit = {}): Promise<Response> {
    try {
      return await this.fetcher(`${this.account.server}/api${route}`, { ...init, redirect: 'error', signal: AbortSignal.timeout(15_000) });
    } catch {
      throw new Error('Could not reach Wrkbench');
    }
  }

  private async signIn(): Promise<void> {
    const { email, password } = this.account;
    const response = await this.request('/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password }) });
    if (!response.ok) throw new Error('Wrkbench refused the email and password in the settings');
    const { token } = z.object({ token: z.string().optional() }).parse(await response.json());
    if (!token) throw new Error('That Wrkbench account uses two-step sign-in. Use a separate viewer account without it');
    this.token = token;
  }

  private async get(route: string): Promise<unknown> {
    if (!this.token) await this.signIn();
    const ask = () => this.request(route, { headers: { authorization: `Bearer ${this.token}` } });
    let response = await ask();
    if (response.status === 401) {
      await this.signIn();
      response = await ask();
    }
    if (!response.ok) throw new Error(`Wrkbench answered ${response.status}`);
    return response.json();
  }

  private async read(route: string): Promise<unknown> {
    if (!this.workspaceId) {
      const mine = workspaces.parse(await this.get('/workspaces'));
      if (mine.some((workspace) => workspace.role !== 'viewer')) throw new Error('The Wrkbench account in the settings can change things. Use an account that only has the Viewer role');
      if (mine.length !== 1) throw new Error('The Wrkbench account in the settings must belong to exactly one workspace');
      this.workspaceId = mine[0].id;
    }
    return this.get(`/workspaces/${this.workspaceId}${route}`);
  }

  async stock(search: string) {
    const words = search.toLowerCase().split(/\s+/).filter(Boolean);
    const unitName = new Map(measures.parse(await this.read('/units')).map((unit) => [unit.id, unit.name]));
    const found = items.parse(await this.read('/items')).filter((item) => {
      const text = `${item.name} ${Object.values(item.fields ?? {}).join(' ')}`.toLowerCase();
      return words.every((word) => text.includes(word));
    });
    return { matches: found.length, items: found.slice(0, 50).map(({ name, quantity, minQuantity, unitId, fields }) => ({ name, quantity, unit: unitId ? (unitName.get(unitId) ?? null) : null, low: minQuantity > 0 && quantity < minQuantity, details: fields })) };
  }

  async loaded() {
    const [attached, stock] = [attachments.parse(await this.read('/sub-units')), items.parse(await this.read('/items'))];
    const byId = new Map(stock.map((item) => [item.id, item]));
    return attached.map((unit) => ({ unit: unit.name, slots: unit.slots.map(({ position, itemId }) => ({ position, item: itemId ? (byId.get(itemId)?.name ?? null) : null, quantity: itemId ? (byId.get(itemId)?.quantity ?? null) : null })) }));
  }

  async queue() {
    return queues.parse(await this.read('/queue')).map(({ machine, jobs }) => ({ machine: machine?.name ?? null, jobs }));
  }
}
