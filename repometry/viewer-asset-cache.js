/** Amount of cache budget charged for a string, without encoding or copying it. */
export function textAsset(value) {
    return value === null ? null : { value, weight: value.length * 2 };
}
/** Share requests in flight and retain only a bounded set of recent results. */
export class ViewerAssetCache {
    maxEntries;
    maxWeight;
    keepMissing;
    pending = new Map();
    ready = new Map();
    weight = 0;
    constructor(maxEntries, maxWeight, keepMissing = false) {
        this.maxEntries = maxEntries;
        this.maxWeight = maxWeight;
        this.keepMissing = keepMissing;
    }
    get(key) {
        const entry = this.ready.get(key);
        if (entry === undefined)
            return undefined;
        this.ready.delete(key);
        this.ready.set(key, entry);
        return entry.value;
    }
    load(key, read) {
        const ready = this.get(key);
        if (ready !== undefined)
            return Promise.resolve(ready);
        const pending = this.pending.get(key);
        if (pending !== undefined)
            return pending;
        const request = read().then(asset => {
            if (asset !== null || this.keepMissing)
                this.retain(key, asset);
            return asset?.value ?? null;
        }).finally(() => this.pending.delete(key));
        this.pending.set(key, request);
        return request;
    }
    retain(key, asset) {
        const weight = (asset?.weight ?? 0) + key.length * 2 + 64;
        if (weight > this.maxWeight)
            return;
        this.ready.set(key, { value: asset?.value ?? null, weight });
        this.weight += weight;
        for (const [oldest, entry] of this.ready) {
            if (this.ready.size <= this.maxEntries && this.weight <= this.maxWeight)
                break;
            this.ready.delete(oldest);
            this.weight -= entry.weight;
        }
    }
}
