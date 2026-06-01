// src/synthetic.js
import { ulid } from 'ulid';

const REGIONS = ['us-east-1', 'us-west-2', 'eu-west-1', 'ap-southeast-1'];
const DEVICES = ['mobile', 'desktop', 'tablet'];
const TIER_WEIGHTS = [['bronze', 0.6], ['silver', 0.3], ['gold', 0.1]];

function pickRandom(arr) {
  return arr[Math.floor(Math.random() * arr.length)];
}

function pickWeighted(weighted) {
  const r = Math.random();
  let cum = 0;
  for (const [value, weight] of weighted) {
    cum += weight;
    if (r < cum) return value;
  }
  return weighted[weighted.length - 1][0];
}

export function syntheticAttributes() {
  const tier = pickWeighted(TIER_WEIGHTS);
  const isVip = tier === 'gold';
  const orderValue = isVip
    ? Math.floor(100 + Math.random() * 400) // VIP orders are high value ($100 - $500)
    : Math.floor(10 + Math.random() * 90);  // regular orders are ($10 - $100)
  return {
    'user.tier': tier,
    'user.is_vip': isVip,
    'order.value': orderValue,
    'geo.region': pickRandom(REGIONS),
    'session.id': ulid(),
    'device.type': pickRandom(DEVICES),
  };
}
