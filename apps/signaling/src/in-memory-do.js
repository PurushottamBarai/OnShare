import { SERVICE_CONFIG } from './constants.js';

const { resources } = SERVICE_CONFIG;

export class InMemoryDONamespace {
  constructor(ClassConstructor, env, limit = resources.maxEntries) {
    this.ClassConstructor = ClassConstructor;
    this.limit = limit;
    this.instances = new Map();
    this.env = env;
  }

  idFromName(name) {
    return { name, toString: () => name };
  }

  sweep() {
    const now = Date.now();
    for (const [key, instance] of this.instances) {
      if (instance.canEvict(now)) {
        this.instances.delete(key);
        instance.dispose?.();
      }
    }
    if (!this.instances.size) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  clear(namespace) {
    if (namespace && namespace !== 'default') {
      for (const key of this.instances.keys()) {
        if (key.startsWith(`${namespace}:`)) {
          this.instances.delete(key);
        }
      }
    } else {
      this.instances.clear();
    }
  }

  lookup(id) {
    return this.instances.has(id.name) ? this.get(id) : null;
  }

  get(id) {
    const key = id.name || id.toString();
    if (!this.instances.has(key)) {
      if (this.instances.size >= this.limit) {
        return { fetch: async () => Response.json({ error: 'Service busy' }, { status: 503 }) };
      }
      if (!this.timer) {
        this.timer = setInterval(() => this.sweep(), resources.sweepIntervalMs);
        this.timer.unref?.();
      }
      const state = { id, storage: new Map() };
      this.instances.set(key, new this.ClassConstructor(state, this.env));
    }
    const instance = this.instances.get(key);
    return {
      fetch: (req) => instance.fetch(req),
      instance,
    };
  }
}
