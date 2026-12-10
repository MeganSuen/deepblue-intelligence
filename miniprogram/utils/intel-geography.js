'use strict';

const cityName = /^[\u3400-\u9fff]{2,12}$/;
const unspecified = new Set(['地域未知', '无', '市', '区', '全市', '市级', '市辖区', '其他', '未知', '不限', '不详']);
const singlePlace = value => typeof value === 'string' && value.trim() === value && value.length > 0 && !unspecified.has(value) &&
  !/[,，、/／;；|+＋\s]/.test(value);

function coverage(intel) {
  const cities = new Map();
  for (const { city, district, park } of intel) {
    if (city === '全国' || !cityName.test(city) || !singlePlace(district)) continue;
    if (!cities.has(city)) cities.set(city, new Map());
    const districts = cities.get(city);
    if (!districts.has(district)) districts.set(district, new Set());
    if (singlePlace(park)) districts.get(district).add(park);
  }
  return cities;
}

function choices(directory, city, district) {
  const byCity = directory.get(city);
  return { districts: [...(byCity?.keys() ?? [])], parks: [...(byCity?.get(district) ?? [])] };
}

function fromCityParks(cityParks) {
  return new Map(Object.entries(cityParks).map(([city, districts]) => [city, new Map(Object.entries(districts))]));
}

function simulatorDirectory() {
  try {
    if (wx.getDeviceInfo?.()?.platform !== 'devtools') return new Map();
    const { cityParks } = wx.getStorageSync('deepblue:city-parks:2026-08-14');
    return fromCityParks(cityParks);
  } catch {
    return new Map();
  }
}

function placeLabels(value) {
  return typeof value === 'string' ? value.normalize('NFKC').split(/[,，、/／;；|+＋\r\n]/).map(label => label.trim())
    .filter(label => label && !unspecified.has(label)) : [];
}

function cityLabels(value) {
  const labels = placeLabels(value).map(name => name.replace(/^(.{2,})市$/, '$1'));
  return [...new Set(labels)];
}

// Keep each association within one city. A bare label shared by several
// possible parents cannot identify a branch of the directory.
function locations(item, city, directory) {
  const cities = cityLabels(item.city);
  const { districts, parks } = normalizeGeography(item.city, item.district, item.park, directory);
  const parents = [];
  for (const name of cities) {
    for (const [area, names] of directory?.get(name) || []) parents.push({ name, area, names });
  }
  const areas = new Set();
  for (const label of districts) {
    const candidates = parents.filter(({ name, area }) => {
      const local = label.startsWith(name + '市') ? label.slice(name.length + 1) :
        label.startsWith(name) ? label.slice(name.length) : label;
      return area === local || area === local + '区';
    });
    if (candidates.length === 1 && candidates[0].name === city) areas.add(candidates[0].area);
    if (!candidates.length && cities.length === 1) areas.add(label);
  }
  // An explicit park contradicting the sole district cannot support either score.
  const conflict = parks.some(park => {
    const candidates = parents.filter(p => p.name === city && p.names.includes(park));
    return areas.size > 0 && candidates.length > 0 && candidates.every(p => !areas.has(p.area));
  });
  if (conflict) areas.clear();
  function matches(park, district) {
    if (conflict) return false;
    if (areas.size && !areas.has(district)) return false;
    const possible = parents.filter(p => p.names.includes(park));
    if (!possible.length) return cities.length === 1 && areas.size === 1 && areas.has(district);
    const local = possible.filter(p => p.name === city && (!areas.size || areas.has(p.area)));
    return local.length === 1 && local[0].area === district &&
      (cities.length === 1 || possible.length === 1);
  }
  return { areas, parks, matches };
}

function normalizeGeography(city, district, park, directory) {
  const cities = cityLabels(city);
  const districts = placeLabels(district);
  const parks = placeLabels(park);
  if (cities.length !== 1) return { districts: [...new Set(districts)], parks: [...new Set(parks)] };
  const name = cities[0];
  const local = label => label.startsWith(name + '市') ? label.slice(name.length + 1) : label;
  const areas = directory?.get(name);
  const names = new Set([...(areas?.values() || [])].flat());
  return {
    districts: [...new Set(districts.map(label => {
      const value = local(label);
      const short = value.startsWith(name) ? value.slice(name.length) : value;
      return [value, short, short + '区'].find(area => areas?.has(area)) || value;
    }))],
    parks: [...new Set(parks.map(label => !names.has(label) && names.has(local(label)) ? local(label) : label))]
  };
}

function regionScope(items, { city }) {
  if (city === '全国') return { rows: items, regionFallback: '' };
  let local = false;
  const rows = items.filter(item => {
    const labels = cityLabels(item.city);
    if (labels.includes(city)) local = true;
    return labels.includes(city) || labels.includes('全国');
  });
  return { rows, regionFallback: local ? '' : 'national' };
}

// Shuffle a copy of the canonical set so every page renders the same badge.
function cityBadge(item, preferred) {
  const cities = cityLabels(item.city).sort();
  if (cities.includes('全国')) return '全国';
  let seed = 2166136261;
  const key = item._id + ':' + cities.join('/');
  for (let i = 0; i < key.length; i++) seed = Math.imul(seed ^ key.charCodeAt(i), 16777619);
  for (let i = cities.length - 1; i > 0; i--) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    const j = Math.floor(seed / 4294967296 * (i + 1));
    [cities[i], cities[j]] = [cities[j], cities[i]];
  }
  const first = cities.indexOf(preferred);
  if (first > 0) cities.unshift(...cities.splice(first, 1));
  return cities.slice(0, 3).join('、') + (cities.length > 3 ? '等' : '');
}

module.exports = { cityBadge, coverage, choices, fromCityParks, simulatorDirectory, placeLabels, cityLabels, locations, normalizeGeography, regionScope };
