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
  stored: Float64Array;
  /** Money in or out in each interval, before wear. */
  cash: Float64Array;
}

/**
 * The most a battery could have earned from known prices. A NaN price means no data.
 *
 * Energy moves in blocks of one interval at rated power, so stored energy is always a whole
 * number of blocks. Working backwards, best[s] is the most that can still be earned with s
 * blocks stored. Each interval compares charging, discharging and waiting. The battery starts
 * empty and losses are taken on discharge.
 */
export function trade(prices: ArrayLike<number>, battery: Battery, perHour = 12): Trading {
  const { power, hours, efficiency, wear } = battery;
  const full = Math.max(1, Math.round(hours * perHour));
  const width = full + 1;
  const block = power / perHour;
  const count = prices.length;
  const choice = new Int8Array(count * width);
  let best = new Float64Array(width);
  let next = new Float64Array(width);
  for (let t = count - 1; t >= 0; t--) {
    const price = prices[t]!;
    const known = !Number.isNaN(price);
    const buy = price * block;
    const sell = (price - wear) * efficiency * block;
    for (let s = 0; s <= full; s++) {
      let value = best[s]!;
      let action = 0;
      if (known && s < full && best[s + 1]! - buy > value + 1e-9) {
        value = best[s + 1]! - buy;
        action = 1;
      }
      if (known && s > 0 && best[s - 1]! + sell > value + 1e-9) {
        value = best[s - 1]! + sell;
        action = -1;
      }
      next[s] = value;
      choice[t * width + s] = action;
    }
    [best, next] = [next, best];
  }

  const action = new Int8Array(count);
  const stored = new Float64Array(count);
  const cash = new Float64Array(count);
  let level = 0;
  for (let t = 0; t < count; t++) {
    const act = choice[t * width + level]!;
    action[t] = act;
    level += act;
    if (act !== 0) cash[t] = act === 1 ? -block * prices[t]! : block * efficiency * prices[t]!;
    stored[t] = level * block;
  }
  return { action, stored, cash };
}

export interface Result {
  /** Earnings after wear. */
  margin: number;
  bought: number;
  sold: number;
  /** Average $/MWh, or NaN if nothing was traded. */
  buyPrice: number;
  sellPrice: number;
  cycles: number;
}

/** Totals for intervals from (inclusive) to (exclusive). */
export function total(trading: Trading, battery: Battery, from = 0, to = trading.action.length, perHour = 12): Result {
  const block = battery.power / perHour;
  let [spent, earned, charges, discharges] = [0, 0, 0, 0];
  for (let t = from; t < to; t++) {
    if (trading.action[t] === 1) {
      charges++;
      spent -= trading.cash[t]!;
    } else if (trading.action[t] === -1) {
      discharges++;
      earned += trading.cash[t]!;
    }
  }
  const bought = charges * block;
  const sold = discharges * block * battery.efficiency;
  return {
    margin: earned - spent - sold * battery.wear,
    bought,
    sold,
    buyPrice: spent / bought,
    sellPrice: earned / sold,
    cycles: discharges / Math.max(1, Math.round(battery.hours * perHour)),
  };
}
