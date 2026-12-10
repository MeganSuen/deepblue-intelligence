'use strict';

const cityName = /^[\u3400-\u9fff]{2,12}$/;
const unspecified = new Set(['无', '市', '区', '全市', '市级', '市辖区', '其他', '未知', '不限', '不详']);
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
  return typeof value === 'string' ? value.split(/[,，、/／;；|+＋\r\n]/).map(label => label.trim())
    .filter(label => label && !unspecified.has(label)) : [];
}

function regionScope(items, { city }) {
  if (city === '全国') return { rows: items, regionFallback: '' };
  const rows = items.filter(item => item.city === city || item.city === '全国');
  return { rows, regionFallback: rows.some(item => item.city === city) ? '' : 'national' };
}

module.exports = { coverage, choices, fromCityParks, simulatorDirectory, placeLabels, regionScope };
