export interface Battery {
  /** Rated power in MW. */
  power: number;
  /** Hours of storage at rated power. */
  hours: number;
  /** Share of charged energy that comes back out, 0 to 1. */
  efficiency: number;
  /** Cost of wear per MWh discharged, in dollars. Stops trades that barely pay. */
  wear: number;
}

export interface Trading {
  /** 1 charging, -1 discharging, 0 idle, for each interval. */
  action: Int8Array;
  /** Stored energy at the end of each interval, in MWh. */
  stored: number[];
  revenue: number;
  wearCost: number;
  bought: number;
  sold: number;
  /** Average $/MWh, or null if nothing was traded. */
  buyPrice: number | null;
  sellPrice: number | null;
  cycles: number;
}

/**
 * The most a battery could have earned from known prices.
 *
 * Energy moves in blocks of one interval at rated power, so stored energy is always a whole
 * number of blocks. Working backwards, best[s] is the most that can still be earned with s
 * blocks stored. Each interval compares charging, discharging and waiting. The battery starts
 * empty and losses are taken on discharge.
 */
export function trade(prices: (number | null)[], battery: Battery, perHour = 12): Trading {
  const { power, hours, efficiency, wear } = battery;
  const full = Math.max(1, Math.round(hours * perHour));
  const block = power / perHour;
  const count = prices.length;
  const choice = new Int8Array(count * (full + 1));
  let best = new Float64Array(full + 1);
  for (let t = count - 1; t >= 0; t--) {
    const next = new Float64Array(full + 1);
    const price = prices[t] ?? null;
    for (let s = 0; s <= full; s++) {
      let value = best[s]!;
      let action = 0;
      if (price !== null) {
        const charge = s < full ? best[s + 1]! - price * block : -Infinity;
        const discharge = s > 0 ? best[s - 1]! + (price - wear) * efficiency * block : -Infinity;
        if (charge > value + 1e-9) [value, action] = [charge, 1];
        if (discharge > value + 1e-9) [value, action] = [discharge, -1];
      }
      next[s] = value;
      choice[t * (full + 1) + s] = action;
    }
    best = next;
  }

  const action = new Int8Array(count);
  const stored: number[] = [];
  let [level, spent, earned, bought, sold] = [0, 0, 0, 0, 0];
  for (let t = 0; t < count; t++) {
    const act = choice[t * (full + 1) + level]!;
    const price = prices[t] ?? 0;
    action[t] = act;
    level += act;
    if (act === 1) {
      bought += block;
      spent += block * price;
    } else if (act === -1) {
      sold += block * efficiency;
      earned += block * efficiency * price;
    }
    stored.push(level * block);
  }
  return {
    action,
    stored,
    revenue: earned - spent,
    wearCost: sold * wear,
    bought,
    sold,
    buyPrice: bought ? spent / bought : null,
    sellPrice: sold ? earned / sold : null,
    cycles: sold / efficiency / (full * block),
  };
}
