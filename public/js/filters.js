/**
 * Web Traffic Map - Filters Module
 * Handles filter UI interactions and state management
 */

/**
 * Initialize filter event listeners
 * All filters are dynamic - they apply immediately on change
 */
function initFilters() {
  // Domain filter - apply immediately
  document.getElementById('filter-domain').addEventListener('change', (e) => {
    AppState.filters.host = e.target.value;
    applyFilters();
  });

  // Device type chips - apply immediately
  document.querySelectorAll('#device-chips .chip').forEach(chip => {
    chip.addEventListener('click', () => {
      // Remove active from all chips
      document.querySelectorAll('#device-chips .chip').forEach(c => {
        c.classList.remove('active');
        c.setAttribute('aria-pressed', 'false');
      });
      // Add active to clicked chip
      chip.classList.add('active');
      chip.setAttribute('aria-pressed', 'true');
      AppState.filters.device_type = chip.dataset.value;
      applyFilters();
    });
  });

  function applyCustomDates() {
    if (!validateDateRange()) return;
    AppState.filters.start_date = document.getElementById('filter-start-date').value;
    AppState.filters.end_date = document.getElementById('filter-end-date').value;
    applyFilters();
  }
  document.getElementById('filter-start-date').addEventListener('change', applyCustomDates);
  document.getElementById('filter-end-date').addEventListener('change', applyCustomDates);

  // Country filter - apply immediately
  document.getElementById('filter-country').addEventListener('change', (e) => {
    AppState.filters.country = e.target.value;
    applyFilters();
  });

  // Home page only toggle - apply immediately
  document.getElementById('filter-home-only').addEventListener('change', (e) => {
    AppState.filters.home_only = e.target.checked;
    applyFilters();
  });

  // Reset filters button
  document.getElementById('reset-filters').addEventListener('click', () => {
    resetFilters();
  });

  document.getElementById('period').addEventListener('change', e => {
    setPeriod(e.target.value);
    applyFilters();
  });
}

// datetime-local uses local wall time. Convert only when sending API requests.
function setPeriod(period) {
  document.getElementById('period').value = period;
  document.getElementById('dates').hidden = period !== 'custom';
  if (period === 'custom') return;

  const end = new Date();
  if (period === 'yesterday') end.setDate(end.getDate() - 1);
  const start = new Date(end);
  start.setDate(start.getDate() - (period === 'month' ? 29 : period === 'week' ? 6 : 0));
  const date = value => [value.getFullYear(), String(value.getMonth() + 1).padStart(2, '0'),
    String(value.getDate()).padStart(2, '0')].join('-');
  AppState.filters.start_date = date(start) + 'T00:00';
  AppState.filters.end_date = date(end) + 'T23:59';
  document.getElementById('filter-start-date').value = AppState.filters.start_date;
  document.getElementById('filter-end-date').value = AppState.filters.end_date;
}

function validateDateRange() {
  const startDate = document.getElementById('filter-start-date').value;
  const endDate = document.getElementById('filter-end-date').value;

  if (startDate && endDate) {
    if (new Date(startDate) > new Date(endDate)) {
      alert('Start date cannot be after end date');
      return false;
    }
  }

  return true;
}
