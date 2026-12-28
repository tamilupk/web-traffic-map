/**
 * Web Traffic Map - Map Module
 * Handles Leaflet map initialization and bubble visualization
 */

// Map instance
let map = null;
let markersLayer = null;

// Aggregation level thresholds
const ZOOM_LEVELS = {
  country: { min: 0, max: 4 },
  region: { min: 5, max: 7 },
  city: { min: 8, max: 11 },
  ip: { min: 12, max: 20 }
};

const BUBBLE_SIZE = { min: 23, max: 64 };

// Small scales use the bundled Natural Earth outlines. Only load street tiles
// on closer views, keeping the full overview independent of a tile service.
function initMap(cartoBasemapApiKey = '') {
  map = L.map('map', {
    center: [22, 8], zoom: 2, minZoom: 0, maxZoom: 18,
    zoomControl: false, zoomSnap: 0.125, preferCanvas: true,
    maxBounds: [[-85, -195], [85, 195]], maxBoundsViscosity: 0.9
  });
  map.attributionControl.setPrefix(false);
  enableTrackpadPinch(map);
  map.attributionControl.addAttribution('<a href="https://db-ip.com/">IP Geolocation by DB-IP</a>');
  L.control.zoom({ position: 'bottomright' }).addTo(map);
  const carto = 'https://{s}.basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}{r}.png';
  const tiles = L.tileLayer(cartoBasemapApiKey
    ? carto + '?key=' + encodeURIComponent(cartoBasemapApiKey)
    : 'https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors' +
      (cartoBasemapApiKey ? ' &copy; <a href="https://carto.com/attributions">CARTO</a>' : ''),
    noWrap: true, maxZoom: 18, subdomains: 'abcd'
  });
  const overview = L.layerGroup();
  function setBaseLayer() {
    const close = getAggregationLevel(map.getZoom()) !== 'country';
    map.removeLayer(close ? overview : tiles);
    map.addLayer(close ? tiles : overview);
  }
  setBaseLayer();
  map.on('zoomend', setBaseLayer);
  resetMapView();
  loadWorld(overview).catch(error => {
    console.error('Cannot load the world map:', error);
    map.off('zoomend', setBaseLayer);
    tiles.addTo(map);
  });

  // Create markers layer group
  markersLayer = L.layerGroup().addTo(map);

  // Handle zoom changes
  let refresh;
  map.on('zoomend', () => {
    const zoom = map.getZoom();
    updateZoomIndicator(zoom);
    // A fast pinch can cross several aggregation levels in a single gesture.
    clearTimeout(refresh);
    if (getAggregationLevel(zoom) !== AppState.level) {
      refresh = setTimeout(() => loadLocations(), 90);
    }
  });

  // Initial zoom level display
  updateZoomIndicator(map.getZoom());
}

async function loadWorld(layer) {
  const polygons = await worldPolygons();
  L.geoJSON({ type: 'MultiPolygon', coordinates: polygons }, {
    interactive: false,
    attribution: '<a href="https://www.naturalearthdata.com/">Natural Earth</a>',
    style: { weight: 0.85, color: '#c4cecb', fillColor: '#fbfbf8', fillOpacity: 1 }
  }).addTo(layer);
  const captions = [
    ['North America', 60, -95], ['South America', -7, -62], ['Europe', 52, 29],
    ['Africa', 9, 20], ['Asia', 51, 92], ['Oceania', -24, 134],
    ['Atlantic Ocean', 16, -37], ['Indian Ocean', -21, 77]
  ];
  for (const [name, lat, lng] of captions) {
    L.marker([lat, lng], {
      interactive: false, keyboard: false, pane: 'overlayPane',
      icon: L.divIcon({ className: name.endsWith('Ocean') ? 'sea' : 'continent',
        html: name, iconSize: [120, 16] })
    }).addTo(layer);
  }
}

// Desktop trackpads send small Ctrl+wheel deltas or Safari scale gestures.
// Bypass Leaflet's mouse-wheel normalization and animation for pinches only.
function enableTrackpadPinch(view) {
  const container = view.getContainer();
  const options = { capture: true, passive: false };
  const gain = 3;
  let frame, anchor, gestureScale;
  let pending = 0;

  function zoomBy(event, levels) {
    pending += levels;
    anchor = Number.isFinite(event.clientX) && Number.isFinite(event.clientY)
      ? view.mouseEventToContainerPoint(event) : view.getSize().divideBy(2);
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = null;
      const zoom = view.getZoom();
      const target = Math.max(view.getMinZoom(), Math.min(view.getMaxZoom(), zoom + pending));
      const snap = view.options.zoomSnap;
      const next = Math.round(target / snap) * snap;
      // Keep small movements that didn't make it to the next zoom step.
      pending = target - next;
      if (next !== zoom) view.setZoomAround(anchor, next, { animate: false });
    });
  }

  container.addEventListener('wheel', event => {
    if (!event.ctrlKey || event.deltaMode !== 0) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    // Pixel-mode pinch deltas represent a logarithmic change in scale.
    if (!gestureScale) zoomBy(event, -event.deltaY * gain / (100 * Math.LN2));
  }, options);

  // Safari reports cumulative scale. Leave touchscreens to Leaflet's touch handler.
  container.addEventListener('gesturestart', event => {
    if (!window.matchMedia('(pointer: fine)').matches) return;
    event.preventDefault();
    gestureScale = event.scale || 1;
  }, options);
  container.addEventListener('gesturechange', event => {
    if (!gestureScale || !(event.scale > 0)) return;
    event.preventDefault();
    zoomBy(event, gain * Math.log2(event.scale / gestureScale));
    gestureScale = event.scale;
  }, options);
  container.addEventListener('gestureend', event => {
    if (!gestureScale) return;
    event.preventDefault();
    gestureScale = null;
  }, options);
}

/**
 * Get aggregation level based on zoom
 * @param {number} zoom - Current zoom level
 * @returns {string} Aggregation level
 */
function getAggregationLevel(zoom) {
  if (zoom <= ZOOM_LEVELS.country.max) return 'country';
  if (zoom <= ZOOM_LEVELS.region.max) return 'region';
  if (zoom <= ZOOM_LEVELS.city.max) return 'city';
  return 'ip';
}

/**
 * Update zoom level indicator
 * @param {number} zoom - Current zoom level
 */
function updateZoomIndicator(zoom) {
  const level = getAggregationLevel(zoom);
  const levelNames = {
    country: 'Country',
    region: 'Region',
    city: 'City',
    ip: 'Individual'
  };

  document.getElementById('zoom-level').textContent = levelNames[level];
}

/**
 * Calculate bubble size based on request count
 * @param {number} count - Request count
 * @param {number} maxCount - Maximum count in dataset
 * @returns {number} Bubble diameter in pixels
 */
function calculateBubbleSize(count, maxCount) {
  if (maxCount === 0) return BUBBLE_SIZE.min;

  // Use sqrt scale for better visualization
  const scale = Math.sqrt(count) / Math.sqrt(maxCount);
  const diameter = BUBBLE_SIZE.min + scale * (BUBBLE_SIZE.max - BUBBLE_SIZE.min);
  return window.innerWidth <= 600 ? 13 + 23 * scale : diameter;
}

// Use the same scale for bubbles and their legend.
function markerColor(count, maxCount) {
  const ratio = count / maxCount;
  if (ratio >= 0.5) return '#5455b9';
  if (ratio >= 0.15) return '#276eb6';
  return '#057d68';
}

function createBubbleMarker(location, size, maxCount) {
  const icon = L.divIcon({
    className: 'bubble-marker-container',
    html: `<div class="bubble-marker" style="--point:${markerColor(location.request_count, maxCount)}">${size >= 22 ? formatCompactNumber(location.request_count) : ''}</div>`,
    iconSize: [size, size],
    iconAnchor: [size / 2, size / 2]
  });
  const place = location.addresses ? location.city : location.client_ip || location.city ||
    location.region || location.country;
  const marker = L.marker([location.latitude, location.longitude], {
    icon, riseOnHover: true, title: (place || 'Location') + ' · ' + formatNumber(location.request_count) + ' requests'
  });

  // Add popup with details
  const popupContent = createPopupContent(location);
  marker.bindPopup(popupContent, {
    maxWidth: 250,
    className: 'custom-popup'
  });

  marker.on('popupopen', () => { AppState.popupOpen = true; });
  marker.on('popupclose', () => { AppState.popupOpen = false; });
  return marker;
}

/**
 * Create popup content with safely rendered details and a bound action
 * @param {Object} location - Location data
 * @returns {HTMLElement} Popup content
 */
function createPopupContent(location) {
  let title = '';
  let details = '';

  if (location.addresses) {
    title = location.city || location.region || location.country || 'Shared location';
  } else if (location.client_ip) {
    title = location.client_ip;
    const place = [location.city, location.region, location.country].filter(Boolean).join(', ');
    details = `<div class="popup-stat">
      <span class="popup-stat-label">Location</span>
      <span class="popup-stat-value">${escapeHtml(place)}</span>
    </div>`;
  } else if (location.city) {
    title = `${location.country_flag || ''} ${location.city}`;
    details = `<div class="popup-stat">
      <span class="popup-stat-label">Region</span>
      <span class="popup-stat-value">${escapeHtml(location.region || '-')}</span>
    </div>
    <div class="popup-stat">
      <span class="popup-stat-label">Country</span>
      <span class="popup-stat-value">${escapeHtml(location.country || '-')}</span>
    </div>`;
  } else if (location.region) {
    title = `${location.country_flag || ''} ${location.region}`;
    details = `<div class="popup-stat">
      <span class="popup-stat-label">Country</span>
      <span class="popup-stat-value">${escapeHtml(location.country || '-')}</span>
    </div>`;
  } else if (location.country) {
    title = `${location.country_flag || ''} ${location.country}`;
  }

  // Add "Show Data" button
  const content = document.createElement('div');
  content.innerHTML = `<div class="popup-content">
    <div class="popup-title">${escapeHtml(title)}</div>
    <div class="popup-stat">
      <span class="popup-stat-label">Requests</span>
      <span class="popup-stat-value">${formatNumber(location.request_count)}</span>
    </div>
    <div class="popup-stat">
      <span class="popup-stat-label">Unique IPs</span>
      <span class="popup-stat-value">${formatNumber(location.unique_ips)}</span>
    </div>
    ${details}
    <button class="popup-show-data-btn">View requests</button>
  </div>`;
  const button = content.querySelector('.popup-show-data-btn');
  if (location.addresses) {
    const list = document.createElement('div');
    list.className = 'popup-addresses';
    for (const address of location.addresses) {
      const item = document.createElement('button');
      item.textContent = `${address.client_ip} (${formatNumber(address.request_count)})`;
      item.addEventListener('click', () => showLocationData(address));
      list.appendChild(item);
    }
    button.replaceWith(list);
  } else {
    button.addEventListener('click', () => showLocationData(location));
  }
  return content;
}

/**
 * Device type icons (SVG)
 */
const DEVICE_ICONS = {
  desktop: '<svg class="device-icon" viewBox="0 0 24 24" fill="currentColor"><path d="M21 2H3c-1.1 0-2 .9-2 2v12c0 1.1.9 2 2 2h7v2H8v2h8v-2h-2v-2h7c1.1 0 2-.9 2-2V4c0-1.1-.9-2-2-2zm0 14H3V4h18v12z"/></svg>',
  mobile: '<svg class="device-icon" viewBox="0 0 24 24" fill="currentColor"><path d="M17 1.01L7 1c-1.1 0-2 .9-2 2v18c0 1.1.9 2 2 2h10c1.1 0 2-.9 2-2V3c0-1.1-.9-1.99-2-1.99zM17 19H7V5h10v14z"/></svg>',
  tablet: '<svg class="device-icon" viewBox="0 0 24 24" fill="currentColor"><path d="M18.5 0h-14A2.5 2.5 0 0 0 2 2.5v19A2.5 2.5 0 0 0 4.5 24h14a2.5 2.5 0 0 0 2.5-2.5v-19A2.5 2.5 0 0 0 18.5 0zm-7 23c-.83 0-1.5-.67-1.5-1.5s.67-1.5 1.5-1.5 1.5.67 1.5 1.5-.67 1.5-1.5 1.5zm7.5-4H4V3h15v16z"/></svg>',
  bot: '<svg class="device-icon" viewBox="0 0 24 24" fill="currentColor"><path d="M12 2a2 2 0 0 1 2 2c0 .74-.4 1.39-1 1.73V7h1a7 7 0 0 1 7 7h1a1 1 0 0 1 1 1v3a1 1 0 0 1-1 1h-1v1a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-1H2a1 1 0 0 1-1-1v-3a1 1 0 0 1 1-1h1a7 7 0 0 1 7-7h1V5.73c-.6-.34-1-.99-1-1.73a2 2 0 0 1 2-2M7.5 13A2.5 2.5 0 0 0 5 15.5 2.5 2.5 0 0 0 7.5 18a2.5 2.5 0 0 0 2.5-2.5A2.5 2.5 0 0 0 7.5 13m9 0a2.5 2.5 0 0 0-2.5 2.5 2.5 2.5 0 0 0 2.5 2.5 2.5 2.5 0 0 0 2.5-2.5 2.5 2.5 0 0 0-2.5-2.5z"/></svg>',
  unknown: '<svg class="device-icon" viewBox="0 0 24 24" fill="currentColor"><path d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm1 17h-2v-2h2v2zm2.07-7.75l-.9.92C13.45 12.9 13 13.5 13 15h-2v-.5c0-1.1.45-2.1 1.17-2.83l1.24-1.26c.37-.36.59-.86.59-1.41 0-1.1-.9-2-2-2s-2 .9-2 2H8c0-2.21 1.79-4 4-4s4 1.79 4 4c0 .88-.36 1.68-.93 2.25z"/></svg>'
};

/**
 * Get device icon HTML
 * @param {string} deviceType - Device type
 * @returns {string} SVG icon HTML
 */
function getDeviceIcon(deviceType) {
  return Object.hasOwn(DEVICE_ICONS, deviceType) ? DEVICE_ICONS[deviceType] : DEVICE_ICONS.unknown;
}

// Group totals come from the full selection. Only fetch the visible page and
// the paths a visitor actually expands.
let modalRequest = 0;

async function showLocationData(location) {
  map.closePopup();
  const params = { ...AppState.filters, mapped: !location.unmapped };
  if (location.client_ip) {
    params.exact_ip = location.client_ip;
  } else if (!location.unmapped) {
    for (const [field, filter] of [['country_code', 'country'], ['region', 'region'], ['city', 'city']]) {
      if (location[field]) params[filter] = location[field];
      else if (location[field] === null) params[filter + '_missing'] = true;
    }
  }
  const title = location.unmapped ? 'Without a location' :
    location.client_ip || location.city || location.region || location.country || 'Unknown location';
  document.getElementById('modal-title').textContent = `${location.country_flag || ''} ${title} · Requests`.trim();
  document.getElementById('request-summary').textContent = '';
  document.getElementById('data-modal').classList.add('active');
  await loadGroups(params, 0);
}

function pageRange(page, total) {
  return `${formatNumber(page.offset + 1)}–${formatNumber(page.offset + page.data.length)} of ${formatNumber(total)}`;
}

async function loadGroups(params, offset) {
  const request = ++modalRequest;
  const body = document.getElementById('modal-table-body');
  const footer = document.querySelector('.request-footer');
  footer.hidden = true;
  body.innerHTML = '<tr><td colspan="8">Loading requests…</td></tr>';
  try {
    const page = await fetchAPI('request-groups', { ...params, offset });
    if (request !== modalRequest) return;
    const { total, unique_ips, groups, limit, data } = page;
    params.through = page.through;
    document.getElementById('request-summary').textContent =
      `${formatNumber(total)} ${total === 1 ? 'request' : 'requests'} · ${formatNumber(unique_ips)} unique ${unique_ips === 1 ? 'IP' : 'IPs'}`;
    if (!data.length) {
      body.innerHTML = '<tr><td colspan="8">No matching requests</td></tr>';
      return;
    }
    body.replaceChildren();
    for (const group of data) appendGroup(body, group, params);
    body.closest('.modal-body').scrollTop = 0;
    const prev = document.getElementById('prev-groups');
    const next = document.getElementById('next-groups');
    prev.disabled = offset === 0;
    next.disabled = offset + limit >= groups;
    prev.onclick = () => loadGroups(params, Math.max(0, offset - limit));
    next.onclick = () => loadGroups(params, offset + limit);
    document.getElementById('group-range').textContent = pageRange(page, groups) + ' groups';
    footer.hidden = groups <= limit;
  } catch (error) {
    if (request !== modalRequest) return;
    body.innerHTML = '<tr><td colspan="8">Could not load requests. <button>Try again</button></td></tr>';
    body.querySelector('button').onclick = () => loadGroups(params, offset);
  }
}

function appendGroup(body, group, params) {
  const row = body.insertRow();
  row.className = 'group-row';
  const provider = group.isp || group.network || 'Unknown';
  const label = !group.isp && group.network ? '<small>Network operator</small>' : '';
  row.innerHTML = `
    <td><button class="expand-icon" aria-label="Show paths" aria-expanded="false">▶</button></td>
    <td class="domain-cell">${escapeHtml(group.host)}</td>
    <td><span class="status-${getStatusClass(group.status)}">${escapeHtml(group.status)}</span></td>
    <td><span class="method-badge">${escapeHtml(group.method)}</span></td>
    <td class="device-cell" title="${escapeHtml(group.device_type)}">${getDeviceIcon(group.device_type)}</td>
    <td class="ip-cell">${escapeHtml(group.client_ip)}</td>
    <td class="isp-cell" title="${escapeHtml(provider)}">${escapeHtml(provider)}${label}</td>
    <td class="count-cell">${formatNumber(group.count)}</td>`;
  const button = row.querySelector('button');
  let paths;
  row.addEventListener('click', () => {
    const expanded = row.classList.toggle('expanded');
    button.setAttribute('aria-expanded', String(expanded));
    button.setAttribute('aria-label', expanded ? 'Hide paths' : 'Show paths');
    if (!paths) {
      paths = document.createElement('tr');
      paths.className = 'path-row';
      const cell = paths.insertCell();
      cell.colSpan = 8;
      row.after(paths);
      loadPaths(cell, group, params, 0);
    }
    paths.classList.toggle('visible', expanded);
  });
}

async function loadPaths(cell, group, params, offset) {
  cell.textContent = 'Loading paths…';
  try {
    const page = await fetchAPI('request-groups/' + group.group_id + '/paths', { ...params, offset });
    if (!page.data.length) {
      cell.textContent = 'This selection changed. Reopen the request list to refresh.';
      return;
    }
    cell.innerHTML = '<div class="path-pager"><span></span><button>Previous paths</button><button>Next paths</button></div><div class="path-list"></div>';
    const pager = cell.querySelector('.path-pager');
    pager.hidden = group.count <= page.limit;
    pager.querySelector('span').textContent = pageRange(page, group.count);
    const [prev, next] = pager.querySelectorAll('button');
    prev.disabled = offset === 0;
    next.disabled = offset + page.limit >= group.count;
    prev.onclick = () => loadPaths(cell, group, params, offset - page.limit);
    next.onclick = () => loadPaths(cell, group, params, offset + page.limit);
    cell.querySelector('.path-list').innerHTML = page.data.map(entry => `
      <div><span class="path-time">${formatDateTime(entry.timestamp)}</span>
      <span class="path-text">${escapeHtml(entry.path)}</span></div>`).join('');
  } catch (error) {
    cell.innerHTML = 'Could not load paths. <button>Try again</button>';
    cell.querySelector('button').onclick = () => loadPaths(cell, group, params, offset);
  }
}

/**
 * Format timestamp to readable date/time
 * @param {string} timestamp - ISO timestamp
 * @returns {string} Formatted date/time
 */
function formatDateTime(timestamp) {
  const date = new Date(timestamp);
  return date.toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit'
  });
}

/**
 * Get status class for badge styling
 * @param {number} status - HTTP status code
 * @returns {string} CSS class suffix
 */
function getStatusClass(status) {
  if (status >= 200 && status < 300) return 'success';
  if (status >= 300 && status < 400) return 'redirect';
  if (status >= 400 && status < 500) return 'client-error';
  if (status >= 500) return 'server-error';
  return 'unknown';
}

// Many IPs resolve to the same city center. Give them one bubble with a
// selectable list of addresses instead of stacking inaccessible markers.
function groupMarkers(locations) {
  const points = new Map();
  const markers = [];
  for (const location of locations) {
    const { latitude, longitude, client_ip } = location;
    if (!Number.isFinite(latitude) || Math.abs(latitude) > 90 ||
        !Number.isFinite(longitude) || Math.abs(longitude) > 180) continue;
    const key = `${latitude},${longitude}`;
    if (!client_ip) {
      markers.push(location);
    } else if (!points.has(key)) {
      const point = { ...location };
      points.set(key, point);
      markers.push(point);
    } else {
      const point = points.get(key);
      point.addresses ??= [{ ...point }];
      point.addresses.push(location);
      point.request_count += location.request_count;
      point.unique_ips += location.unique_ips;
    }
  }
  return markers;
}

let firstView = true;
function updateMapMarkers(locations, fit = false) {
  markersLayer.clearLayers();
  const markers = groupMarkers(locations);
  const maxCount = markers.reduce((max, point) => Math.max(max, point.request_count), 0);
  for (const point of markers) {
    const size = calculateBubbleSize(point.request_count, maxCount);
    markersLayer.addLayer(createBubbleMarker(point, size, maxCount));
  }

  const message = document.getElementById('map-message');
  message.hidden = markers.length > 0;
  message.textContent = 'No mapped requests for these filters';
  const legend = document.getElementById('legend');
  legend.hidden = !maxCount;
  legend.textContent = 'Requests';
  if (maxCount) {
    for (const count of new Set([1, Math.ceil(maxCount / 4), maxCount])) {
      const item = document.createElement('span');
      item.style.setProperty('--point', markerColor(count, maxCount));
      item.style.setProperty('--diameter', calculateBubbleSize(count, maxCount) / 3 + 'px');
      item.textContent = formatCompactNumber(count);
      legend.appendChild(item);
    }
  }

  // Live refreshes preserve the viewport. A changed filter may select points
  // on the other side of the world, or have no coordinates yet.
  if (fit && !markers.length) firstView = true;
  if ((firstView || fit) && markers.length) {
    const maxZoom = firstView ? ZOOM_LEVELS.country.max : Math.max(map.getZoom(), 4);
    firstView = false;
    map.fitBounds(markers.map(p => [p.latitude, p.longitude]), {
      padding: [window.innerWidth <= 600 ? 24 : 80, 65], maxZoom, animate: false
    });
  }
}

/**
 * Format number in compact form (1.2K, 3.4M)
 * @param {number} num - Number to format
 * @returns {string} Formatted number
 */
function formatCompactNumber(num) {
  if (num >= 1000000) {
    return (num / 1000000).toFixed(1) + 'M';
  }
  if (num >= 1000) {
    return (num / 1000).toFixed(1) + 'K';
  }
  return num.toString();
}

function resetMapView() {
  const points = AppState.locations.map(point => [point.latitude, point.longitude]);
  map.fitBounds(points.length ? points : [[-50, -160], [73, 175]], {
    padding: [42, 60], maxZoom: ZOOM_LEVELS.country.max, animate: false
  });
}
