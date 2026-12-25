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

interface Unit {
  /** Most blocks it can hold. A block is one interval at rated power. */
  full: number;
  block: number;
  efficiency: number;
  wear: number;
}
const unit = ({ power, hours, efficiency, wear }: Battery, perHour: number): Unit => ({
  full: Math.max(1, Math.round(hours * perHour)),
  block: power / perHour,
  efficiency,
  wear,
});

/** The best action at one price, given what each level of stored energy is worth afterwards. */
function decide(price: number, level: number, worth: Float64Array, { full, block, efficiency, wear }: Unit): -1 | 0 | 1 {
  if (Number.isNaN(price)) return 0;
  const wait = worth[level]! + 1e-9;
  const charge = level < full ? worth[level + 1]! - price * block : -Infinity;
  const sell = level > 0 ? worth[level - 1]! + (price - wear) * efficiency * block : -Infinity;
  if (charge > wait && charge >= sell) return 1;
  return sell > wait ? -1 : 0;
}

/** What each level of stored energy is worth before an interval, from its worth after it. */
function before(price: number, after: Float64Array, into: Float64Array, u: Unit) {
  for (let s = 0; s <= u.full; s++) {
    const act = decide(price, s, after, u);
    into[s] = act === 1 ? after[s + 1]! - price * u.block : act === -1 ? after[s - 1]! + (price - u.wear) * u.efficiency * u.block : after[s]!;
  }
}

function follow(prices: ArrayLike<number>, u: Unit, choose: (interval: number, level: number) => number): Trading {
  const count = prices.length;
  const action = new Int8Array(count);
  const stored = new Float64Array(count);
  const cash = new Float64Array(count);
  let level = 0;
  for (let t = 0; t < count; t++) {
    const act = choose(t, level);
    action[t] = act;
    level += act;
    if (act !== 0) cash[t] = act === 1 ? -u.block * prices[t]! : u.block * u.efficiency * prices[t]!;
    stored[t] = level * u.block;
  }
  return { action, stored, cash };
}

/**
 * The most a battery could have earned from known prices. A NaN price means no data.
 *
 * Energy moves in blocks of one interval at rated power, so stored energy is always a whole
 * number of blocks. Working backwards gives the most that can still be earned from each level of
 * stored energy. The battery starts empty and losses are taken on discharge.
 */
export function trade(prices: ArrayLike<number>, battery: Battery, perHour = 12): Trading {
  const u = unit(battery, perHour);
  const width = u.full + 1;
  const choice = new Int8Array(prices.length * width);
  let after = new Float64Array(width);
  let now = new Float64Array(width);
  for (let t = prices.length - 1; t >= 0; t--) {
    for (let s = 0; s <= u.full; s++) choice[t * width + s] = decide(prices[t]!, s, after, u);
    before(prices[t]!, after, now, u);
    [after, now] = [now, after];
  }
  return follow(prices, u, (t, level) => choice[t * width + level]!);
}

/** Days of history the forecast strategy needs before it starts, and the most it uses. */
export const HISTORY = { least: 3, most: 7 };

/**
 * What a battery earns when it cannot see ahead.
 *
 * It expects each day to look like the median of the last few days, interval by interval. That
 * gives a value for stored energy at every moment. It then sees only the current price, and
 * charges or sells when that beats keeping the energy. It waits until it has enough history.
 */
export function tradeOnForecast(prices: Float64Array, battery: Battery, perHour = 12): Trading {
  const u = unit(battery, perHour);
  const width = u.full + 1;
  const day = 24 * perHour;
  const worth = new Float64Array((day + 1) * width);
  let planned = -1;
  return follow(prices, u, (t, level) => {
    const today = Math.floor(t / day);
    if (today < HISTORY.least) return 0;
    if (today !== planned) {
      planned = today;
      const first = Math.max(0, today - HISTORY.most);
      const expected = Float64Array.from({ length: day }, (_, n) => {
        const past = [];
        for (let d = first; d < today; d++) if (!Number.isNaN(prices[d * day + n]!)) past.push(prices[d * day + n]!);
        past.sort((a, b) => a - b);
        return past.length ? (past[(past.length - 1) >> 1]! + past[past.length >> 1]!) / 2 : NaN;
      });
      // Tomorrow is expected to look the same, so energy kept overnight has a value.
      let after = new Float64Array(width);
      let now = new Float64Array(width);
      for (let n = 2 * day - 1; n >= 0; n--) {
        if (n < day) worth.set(after, (n + 1) * width);
        before(expected[n % day]!, after, now, u);
        [after, now] = [now, after];
      }
    }
    const n = t % day;
    return decide(prices[t]!, level, worth.subarray((n + 1) * width, (n + 2) * width), u);
  });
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
