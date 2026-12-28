/**
 * Web Traffic Map - Main Application
 * Initializes the app and coordinates between components
 */

// Global state
const AppState = {
  filters: {
    host: '',
    device_type: '',
    start_date: '',
    end_date: '',
    ip: '',
    country: '',
    home_only: false
  },
  stats: null,
  locations: [],
  level: 'country',
  popupOpen: false,
  domains: [],
  countries: [],
  lastLogId: null
};

/**
 * Initialize the application
 */
async function initApp() {
  // Require authentication before loading anything
  if (!Auth.requireAuth()) return;

  console.log('Initializing Web Traffic Map...');

  setPeriod('today');

  // Initialize map
  let cartoBasemapApiKey = '';
  try {
    const response = await Auth.fetch('/api/map-config');
    if (!response.ok) throw new Error('Could not load map configuration');
    const mapConfig = await response.json();
    cartoBasemapApiKey = mapConfig.cartoBasemapApiKey || '';
  } catch (error) {
    console.error('Error loading map configuration:', error);
  }
  initMap(cartoBasemapApiKey);

  // Initialize filters
  initFilters();

  // Initialize modal
  initModal();
  document.getElementById('stat-unmapped').addEventListener('click', () => {
    showLocationData({ unmapped: true });
  });

  // Initialize mobile sidebar
  initMobileSidebar();

  // Initialize refresh button
  document.getElementById('refresh-data').addEventListener('click', () => {
    applyFilters();
  });

  document.getElementById('fit-map').addEventListener('click', resetMapView);

  // Start live polling for new hits
  startLivePolling();

  // Load initial data
  showLoading(true);

  try {
    await Promise.all([
      loadDomains(),
      loadCountries(),
      loadStats(),
      loadLocations()
    ]);
  } catch (error) {
    console.error('Error loading initial data:', error);
  }

  showLoading(false);
}

/**
 * Initialize modal event listeners
 */
function initModal() {
  const modal = document.getElementById('data-modal');
  const closeBtn = document.getElementById('modal-close');

  // Close on X button
  closeBtn.addEventListener('click', () => {
    modal.classList.remove('active');
  });

  // Close on overlay click
  modal.addEventListener('click', (e) => {
    if (e.target === modal) {
      modal.classList.remove('active');
    }
  });

  // Close on Escape key
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && modal.classList.contains('active')) {
      modal.classList.remove('active');
    }
  });
}

/**
 * Initialize mobile sidebar interactions
 */
function initMobileSidebar() {
  const toggleBtn = document.getElementById('sidebar-toggle');
  const sidebar = document.getElementById('sidebar');
  const app = document.querySelector('.app');

  if (!toggleBtn || !sidebar || !app) return;

  function setSidebarState(isOpen) {
    sidebar.classList.toggle('active', isOpen);
    app.classList.toggle('sidebar-open', isOpen);
    toggleBtn.setAttribute('aria-expanded', String(isOpen));
  }

  toggleBtn.addEventListener('click', () => {
    const isActive = sidebar.classList.contains('active');
    setSidebarState(!isActive);
  });

  // Close sidebar on escape key
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && sidebar.classList.contains('active')) {
      setSidebarState(false);
    }
  });

  // Close sidebar when clicking outside (on the map)
  const mapContainer = document.getElementById('map');
  if (mapContainer) {
    mapContainer.addEventListener('click', () => {
      if (window.innerWidth <= 768 && sidebar.classList.contains('active')) {
        setSidebarState(false);
      }
    });
  }
}

/**
 * Fetch data from API
 * @param {string} endpoint - API endpoint
 * @param {Object} params - Query parameters
 * @returns {Promise<Object>} API response data
 */
async function fetchAPI(endpoint, params = {}) {
  const url = new URL(`/api/${endpoint}`, window.location.origin);

  // Add non-empty params to URL
  Object.entries(params).forEach(([key, value]) => {
    if (value !== '' && value !== null && value !== undefined) {
      if (key === 'start_date' || key === 'end_date') {
        const local = new Date(value);
        if (key === 'end_date') local.setSeconds(59);
        value = local.toISOString();
      }
      url.searchParams.append(key, value);
    }
  });

  const response = await Auth.fetch(url);
  if (!response.ok) {
    throw new Error(`API error: ${response.status}`);
  }

  return response.json();
}

/**
 * Load available domains for filter
 */
async function loadDomains() {
  try {
    const result = await fetchAPI('domains');
    if (result.success) {
      AppState.domains = result.data;
      populateDomainFilter(result.data);
    }
  } catch (error) {
    console.error('Error loading domains:', error);
  }
}

/**
 * Load available countries for filter
 */
async function loadCountries() {
  try {
    const result = await fetchAPI('countries');
    if (result.success) {
      AppState.countries = result.data;
      populateCountryFilter(result.data);
    }
  } catch (error) {
    console.error('Error loading countries:', error);
  }
}

/**
 * Load statistics
 */
let statsRequest = 0;
async function loadStats() {
  const request = ++statsRequest;
  try {
    const result = await fetchAPI('stats', AppState.filters);
    if (result.success && request === statsRequest) {
      AppState.stats = result.data;
      updateStatsDisplay(result.data);
      updateTopCountries(result.data.byCountry);
    }
  } catch (error) {
    console.error('Error loading stats:', error);
  }
}

/**
 * Load location data for map
 */
let locationsRequest = 0;
async function loadLocations(fit = false) {
  const request = ++locationsRequest;
  const zoom = map ? map.getZoom() : 3;
  const level = getAggregationLevel(zoom);

  try {
    const result = await fetchAPI('locations', {
      ...AppState.filters,
      level
    });

    if (result.success && request === locationsRequest && level === getAggregationLevel(map.getZoom())) {
      AppState.level = level;
      AppState.locations = result.data;
      updateMapMarkers(result.data, fit);
    }
  } catch (error) {
    if (request === locationsRequest) {
      const message = document.getElementById('map-message');
      message.hidden = false;
      message.textContent = 'Could not load locations. Refresh to try again.';
    }
    console.error('Error loading locations:', error);
  }
}

/**
 * Populate domain filter dropdown
 * @param {Array<string>} domains - List of domains
 */
function populateDomainFilter(domains) {
  const select = document.getElementById('filter-domain');
  select.innerHTML = '<option value="">All domains</option>';

  domains.forEach(domain => {
    const option = document.createElement('option');
    option.value = domain;
    option.textContent = domain;
    select.appendChild(option);
  });
}

/**
 * Populate country filter dropdown
 * @param {Array<Object>} countries - List of countries
 */
function populateCountryFilter(countries) {
  const select = document.getElementById('filter-country');
  select.innerHTML = '<option value="">All countries</option>';

  countries.forEach(country => {
    const option = document.createElement('option');
    option.value = country.country_code;
    option.textContent = `${country.country_flag || ''} ${country.country}`;
    select.appendChild(option);
  });
  select.value = AppState.filters.country;
}

/**
 * Update stats display
 * @param {Object} stats - Statistics data
 */
function updateStatsDisplay(stats) {
  document.getElementById('stat-total').textContent = formatNumber(stats.total);
  document.getElementById('stat-unique').textContent = formatNumber(stats.unique_ips);
  const missing = stats.total - stats.mapped_requests;
  const mapped = document.getElementById('stat-mapped');
  mapped.textContent = formatNumber(stats.mapped_requests) + ' mapped';
  mapped.title = formatNumber(stats.mapped_ips) + ' IPs with coordinates';
  const button = document.getElementById('stat-unmapped');
  button.hidden = !missing;
  button.textContent = formatNumber(missing) + ' unmapped';
  button.title = 'View requests without a location';
  renderActivity(stats.activity);
}

function renderActivity(values) {
  const start = new Date(AppState.filters.start_date).getTime();
  const end = new Date(AppState.filters.end_date).getTime() + 60000;
  const chart = document.getElementById('activity');
  chart.hidden = !values || !Number.isFinite(end - start) || start >= end;
  if (chart.hidden) return;
  const step = (end - start) / values.length;
  const labels = document.getElementById('ticks');
  const bars = document.getElementById('bars');
  labels.replaceChildren();
  bars.replaceChildren();
  const max = Math.max(1, ...values);
  const longRange = step > 3600000 * 2;
  const time = { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' };
  const date = { month: 'short', day: 'numeric' };
  values.forEach((count, index) => {
    const at = new Date(start + index * step);
    const bar = document.createElement('span');
    bar.style.height = (count / max * 100) + '%';
    bar.title = at.toLocaleString('en-US', { ...date, ...time }) + ' – ' +
      new Date(at.getTime() + step).toLocaleString('en-US', { ...date, ...time }) +
      ' · ' + formatNumber(count) + ' requests';
    bars.appendChild(bar);
    if (index % 6 === 0) {
      const tick = document.createElement('span');
      tick.textContent = at.toLocaleString('en-US', longRange ? date : time);
      labels.appendChild(tick);
    }
  });
}

function updateTopCountries(countries) {
  const list = document.getElementById('country-list');
  const known = countries.filter(item => item.country && item.country_code).slice(0, 10);
  list.replaceChildren();
  if (!known.length) list.innerHTML = '<li class="muted">No countries in this period</li>';
  for (const country of known) {
    const li = document.createElement('li');
    const button = document.createElement('button');
    const code = country.country_code;
    const flag = /^[A-Z]{2}$/.test(code)
      ? String.fromCodePoint(...[...code].map(c => c.charCodeAt(0) + 127397)) : '';
    button.innerHTML = `<span aria-hidden="true">${flag}</span>
      <span class="country-name">${escapeHtml(country.country)}</span>
      <span class="track"><span style="width:${100 * country.count / known[0].count}%"></span></span>
      <span class="country-count">${formatNumber(country.count)}</span>`;
    button.addEventListener('click', () => {
      const select = document.getElementById('filter-country');
      select.value = code;
      select.dispatchEvent(new Event('change'));
      if (document.getElementById('sidebar').classList.contains('active')) {
        document.getElementById('sidebar-toggle').click();
      }
    });
    li.appendChild(button);
    list.appendChild(li);
  }
}

async function applyFilters() {
  showLoading(true);
  await Promise.all([loadStats(), loadLocations(true)]);
  showLoading(false);
}

function resetFilters() {
  setPeriod('today');
  Object.assign(AppState.filters, { host: '', device_type: '', ip: '', country: '', home_only: false });
  document.getElementById('filter-domain').value = '';
  document.getElementById('filter-country').value = '';
  document.getElementById('filter-home-only').checked = false;
  document.querySelectorAll('#device-chips .chip').forEach(chip => {
    chip.classList.toggle('active', chip.dataset.value === '');
    chip.setAttribute('aria-pressed', String(chip.dataset.value === ''));
  });
  applyFilters();
}

/**
 * Show a snackbar notification for a new hit
 * @param {Object} hit - Log entry details
 */
function showSnackbar(hit) {
  const container = document.getElementById('snackbar-container');
  if (!container) return;

  const snackbar = document.createElement('div');
  snackbar.className = 'snackbar';
  
  const location = hit.city && hit.country ? `${hit.city}, ${hit.country}` : (hit.country || 'Unknown Location');
  const deviceIcon = getDeviceIcon(hit.device_type);

  snackbar.innerHTML = `
    <div class="snackbar-header">
      <span class="snackbar-title">New visitor</span>
    </div>
    <div class="snackbar-content">
      <div class="snackbar-item full-width">
        <span class="snackbar-label">Domain</span>
        <span class="snackbar-value" title="${escapeHtml(hit.host)}">${escapeHtml(hit.host)}</span>
      </div>
      <div class="snackbar-item">
        <span class="snackbar-label">IP Address</span>
        <span class="snackbar-value">${escapeHtml(hit.client_ip)}</span>
      </div>
      <div class="snackbar-item">
        <span class="snackbar-label">Device</span>
        <span class="snackbar-value">${escapeHtml(hit.device_type || 'unknown')}</span>
      </div>
      <div class="snackbar-item">
        <span class="snackbar-label">Location</span>
        <span class="snackbar-value">${escapeHtml(location)}</span>
      </div>
      <div class="snackbar-item">
        <span class="snackbar-label">ISP</span>
        <span class="snackbar-value" title="${escapeHtml(hit.isp || 'unknown')}">${escapeHtml(hit.isp || 'unknown')}</span>
      </div>
    </div>
    <div class="snackbar-progress" id="progress-${Date.now()}"></div>
  `;

  container.appendChild(snackbar);

  // Auto-close after 5 seconds
  const timeout = 5000;
  const progressBar = snackbar.querySelector('.snackbar-progress');
  
  if (progressBar) {
    progressBar.animate([
      { transform: 'scaleX(1)' },
      { transform: 'scaleX(0)' }
    ], {
      duration: timeout,
      easing: 'linear'
    });
  }

  setTimeout(() => {
    snackbar.classList.add('hiding');
    setTimeout(() => {
      snackbar.remove();
    }, 300);
  }, timeout);
}

/**
 * Show/hide loading overlay
 * @param {boolean} show - Whether to show loading
 */
function showLoading(show) {
  const overlay = document.getElementById('loading-overlay');
  overlay.classList.toggle('active', show);
}

/**
 * Format number with commas
 * @param {number} num - Number to format
 * @returns {string} Formatted number
 */
function formatNumber(num) {
  if (num === null || num === undefined) return '--';
  return num.toLocaleString();
}

/**
 * Start polling for new hits to show snackbars
 */
async function startLivePolling() {
  let revision;
  let day = new Date().toDateString();
  // Initial fetch to get the current latest ID
  try {
    const result = await fetchAPI('logs', { limit: 1, home_only: true });
    syncStatus(true);
    revision = result.revision;
    if (result.success && result.data.length > 0) {
      AppState.lastLogId = result.data[0].id;
    }
  } catch (error) {
    syncStatus(false);
    console.error('Error initializing live polling:', error);
  }

  // Poll every 10 seconds for new hits
  setInterval(async () => {
    try {
      // Fetch the latest hits
      const result = await fetchAPI('logs', { limit: 5, home_only: true });
      syncStatus(true);
      const period = document.getElementById('period').value;
      const now = new Date().toDateString();
      if (now !== day && period !== 'custom') {
        setPeriod(period);
        revision = null;
      }
      day = now;
      // A lookup may finish long after the hit, including on non-home pages.
      if (result.success && result.revision !== revision && !AppState.popupOpen) {
        revision = result.revision;
        await Promise.all([loadStats(), loadLocations(), loadCountries()]);
      }
      if (result.success && result.data.length > 0) {
        const newHits = [];
        
        // If we don't have a lastLogId yet, just set it
        if (AppState.lastLogId === null) {
          AppState.lastLogId = result.data[0].id;
          return;
        }

        // Find all hits newer than our last seen ID
        for (const hit of result.data) {
          if (hit.id > AppState.lastLogId) {
            newHits.push(hit);
          } else {
            break;
          }
        }

        // Show snackbars for new hits (newest first, so we reverse to show in order)
        newHits.reverse().forEach(hit => {
          showSnackbar(hit);
        });

        // Update last seen ID
        if (result.data.length > 0) {
          AppState.lastLogId = result.data[0].id;
        }
      }
    } catch (error) {
      syncStatus(false);
      console.error('Error polling for new hits:', error);
    }
  }, 10000);
}

function syncStatus(ok) {
  const status = document.getElementById('sync-status');
  if (!status) return;
  status.classList.toggle('offline', !ok);
  status.textContent = ok ? 'Live' : 'Reconnecting';
  status.title = ok ? 'Last checked ' + new Date().toLocaleTimeString() : 'Retrying in 10 seconds';
}

document.addEventListener('DOMContentLoaded', initApp);
