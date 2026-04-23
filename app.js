/**
 * Magnolia Intelligence — Core Application Logic
 * Premium Institutional Intelligence for Mississippi Nonprofits
 */

// ═══════════════════════════════════════════════════════════════════════════
// Configuration
// ═══════════════════════════════════════════════════════════════════════════

const API_BASE = 'https://projects.propublica.org/nonprofits/api/v2';
const RESULTS_PER_PAGE = 25;
const DEBOUNCE_MS = 400;
const CACHE_TTL = 5 * 60 * 1000; // 5 minutes

// ═══════════════════════════════════════════════════════════════════════════
// State Management
// ═══════════════════════════════════════════════════════════════════════════

const state = {
  // Search state
  query: '',
  selectedNTEE: null,
  selectedCCode: null,
  currentPage: 0,
  totalResults: 0,
  numPages: 0,
  
  // Results
  organizations: [],
  
  // UI state
  viewMode: 'table', // 'table' or 'cards'
  activeSection: 'home', // 'home', 'results', 'saved', 'grants'
  isLoading: false,
  grantFilter: 'all',
  selectedCounties: [],   // multi-select: main search county filter
  grantsCounties: [],     // multi-select: grants page county filter
  isLoadingDetail: false,
  
  // Detail modal
  selectedOrg: null,
  selectedOrgFilings: [],
  
  // Saved orgs (persisted to localStorage)
  savedOrgs: (() => {
    try {
      return JSON.parse(localStorage.getItem('magnolia_saved_orgs') || '[]');
    } catch (e) {
      console.warn('Failed to parse saved organizations, resetting...', e);
      return [];
    }
  })(),
  
  // Profile
  userProfile: (() => {
    try {
      return JSON.parse(localStorage.getItem('magnolia_profile') || '{"causes":[], "counties":[]}');
    } catch (e) {
      console.warn('Failed to parse user profile, resetting...', e);
      return {"causes":[], "counties":[]};
    }
  })(),
  
  // History
  history: ['home'],
  
  // Cache
  cache: {},
  
  // Featured filter
  featuredCategory: null,
  
  // Calendar state
  calendarDate: new Date(),
  grantViewMode: 'list', // 'list' or 'calendar'
  
  // Workspace (Tracked grants, pipeline, and personal/community notes)
  workspace: (() => {
    try {
      return JSON.parse(localStorage.getItem('magnolia_workspace') || '{"tracked": {}, "notes": {}}');
    } catch (e) {
      console.warn('Failed to parse workspace, resetting...', e);
      return {"tracked": {}, "notes": {}};
    }
  })(),
};

// ═══════════════════════════════════════════════════════════════════════════
// API Client
// ═══════════════════════════════════════════════════════════════════════════

const api = {
  /**
   * Search organizations via ProPublica API
   * Falls back to CORS proxy when running from file:// protocol
   */
  async search(query = '', nteeId = null, cCodeId = null, page = 0) {
    // Manually construct parameters to ensure perfect bracket encoding for ProPublica
    let urlParams = `state[id]=MS&page=${page}`;
    if (query) urlParams += `&q=${encodeURIComponent(query)}`;
    if (nteeId) urlParams += `&ntee[id]=${encodeURIComponent(nteeId)}`;
    if (cCodeId) urlParams += `&c_code[id]=${encodeURIComponent(cCodeId)}`;
    
    const cacheKey = `search:${urlParams}`;
    const cached = state.cache[cacheKey];
    if (cached && Date.now() - cached.ts < CACHE_TTL) {
      return cached.data;
    }
    
    const directUrl = `${API_BASE}/search.json?${urlParams}`;
    
    try {
      // Attempt search with structured filters first
      let data = await this.fetchWithRetry(directUrl);
      
      // Fallback Strategy: If structured state search returns 0, try keyword state search
      if ((!data.organizations || data.organizations.length === 0) && query && query !== 'Foundation') {
        const fallbackUrl = `${API_BASE}/search.json?q=${encodeURIComponent(query + ' Mississippi')}&page=${page}`;
        const fallbackData = await this.fetchWithRetry(fallbackUrl);
        if (fallbackData.organizations && fallbackData.organizations.length > 0) {
          data = fallbackData;
        }
      }
      
      state.cache[cacheKey] = { data, ts: Date.now() };
      return data;
    } catch (err) {
      console.error('All API attempts failed:', err);
      throw new Error('All API connection attempts failed. This is usually a CORS/Local File issue.');
    }
  },

  /**
   * Helper for retrying fetches with across multiple proxies
   */
  async fetchWithRetry(url) {
    // 1. Direct fetch
    try {
      const resp = await fetch(url);
      if (resp.ok) return await resp.json();
    } catch (e) {}

    // 2. AllOrigins Proxy
    try {
      const proxyUrl = `https://api.allorigins.win/raw?url=${encodeURIComponent(url)}`;
      const resp = await fetch(proxyUrl);
      if (resp.ok) return await resp.json();
    } catch (e) {}

    // 3. Codetabs Proxy
    try {
      const backupUrl = `https://api.codetabs.com/v1/proxy?url=${encodeURIComponent(url)}`;
      const resp = await fetch(backupUrl);
      if (resp.ok) return await resp.json();
    } catch (e) {}

    throw new Error('All proxies failed');
  },
  
  /**
   * Get full organization details + filings by EIN
   * Falls back to CORS proxy when running from file:// protocol
   */
  async getOrganization(ein) {
    const cacheKey = `org:${ein}`;
    const cached = state.cache[cacheKey];
    if (cached && Date.now() - cached.ts < CACHE_TTL) return cached.data;
    
    const url = `${API_BASE}/organizations/${ein}.json`;
    const data = await this.fetchWithRetry(url);
    state.cache[cacheKey] = { data, ts: Date.now() };
    return data;
  },

  async getGrants(ein) {
    const cacheKey = `grants:${ein}`;
    const cached = state.cache[cacheKey];
    if (cached && Date.now() - cached.ts < CACHE_TTL) return cached.data;
    
    const url = `${API_BASE}/organizations/${ein}/grants.json`;
    const data = await this.fetchWithRetry(url);
    state.cache[cacheKey] = { data, ts: Date.now() };
    return data;
  },

  /**
   * Search for live Federal Grants via Grants.gov API
   */
  async searchFederalGrants(query = 'Mississippi', page = 1) {
    // Grants.gov Search API 2.0 via GET for better proxy compatibility
    const params = new URLSearchParams({
      keyword: query || 'Mississippi',
      rows: '25',
      startRecord: String((page - 1) * 25),
      oppStatuses: 'posted'
    });
    
    const url = `https://api.grants.gov/v1/api/search2?${params.toString()}`;
    const cacheKey = `federal:${url}`;

    if (state.cache[cacheKey] && (Date.now() - state.cache[cacheKey].ts < CACHE_TTL)) {
      return state.cache[cacheKey].data;
    }

    try {
      // Switch to corsproxy.io (often more robust against government API SSL configs)
      const proxyUrl = `https://corsproxy.io/?${encodeURIComponent(url)}`;
      const resp = await fetch(proxyUrl);
      
      if (!resp.ok) throw new Error('Federal API unreachable');
      const data = await resp.json();
      
      const results = (data.opps || []).map(o => ({
        id: `fed-${o.id}`,
        name: o.title,
        funder: o.agencyCode || 'Federal Government',
        amount: 'See Opportunity',
        deadline: o.closeDate || 'Multiple',
        description: `Federal funding opportunity: ${o.number}. Focus: ${o.fundingInstrumentType || 'Grant'}.`,
        eligibility: [o.eligibilityCodeLabel || 'Eligible Entities'],
        focusAreas: [o.categoryCodeLabel || 'Federal Aid'],
        geoFocus: 'Statewide / National',
        applyUrl: `https://www.grants.gov/web/grants/view-opportunity.html?oppId=${o.id}`,
        category: 'government',
        status: 'open',
        isFederal: true
      }));

      const standardized = {
        organizations: results,
        total_results: data.hitCount || 0,
        num_pages: Math.ceil((data.hitCount || 0) / 25),
        cur_page: page
      };

      state.cache[cacheKey] = { data: standardized, ts: Date.now() };
      return standardized;
    } catch (err) {
      console.error('Federal search failed:', err);
      return { organizations: [], total_results: 0 };
    }
  },

  /**
   * Discover and extract new foundations from ProPublica Database (subseccd 92 = 990-PF)
   */
  async discoverFoundations(page = 0) {
    const urlParams = `subseccd[id]=92&state[id]=MS&page=${page}`;
    const directUrl = `${API_BASE}/search.json?${urlParams}`;
    
    try {
      const data = await this.fetchWithRetry(directUrl);
      return data;
    } catch (err) {
      console.error('Foundation discovery failed:', err);
      return { organizations: [], total_results: 0 };
    }
  }
};

// ═══════════════════════════════════════════════════════════════════════════
// UI Rendering
// ═══════════════════════════════════════════════════════════════════════════

const ui = {
  /**
   * Initialize the application
   */
  init() {
    console.log('MS Grant Engine Initializing...');
    
    // Handle browser back/forward buttons
    window.onpopstate = (event) => {
      if (event.state && event.state.section) {
        this.showSection(event.state.section, false);
      }
    };

    try {
      if (typeof MS_FOUNDATIONS === 'undefined') {
        throw new Error('Data database (ms-foundations.js) failed to load. Check script order.');
      }
      this.populateCountyDropdowns();
      this.renderCategoryCards();
      this.renderForYouFeed();
      this.renderFeaturedFoundations();
      this.renderGrantPreview();
      this.renderDeadlineCountdown();
      this.updateSavedCount();
      this.updateGrantsCount();
      this.bindEvents();
      
      // Kick off stats update with a slight micro-delay to ensure DOM paint
      setTimeout(() => this.updateStats(), 50);
    } catch (e) {
      console.error('Init Error:', e);
      const errDisplay = document.getElementById('init-error-display');
      if (errDisplay) {
        errDisplay.style.display = 'block';
        errDisplay.innerHTML = `<strong>Initialization Error:</strong> ${e.message}`;
      }
    }
  },

  /**
   * Populate all county multi-select pickers
   */
  populateCountyDropdowns() {
    ['main', 'grants', 'profile'].forEach(pickerId => {
      const list = document.getElementById(`county-list-${pickerId}`);
      if (!list) return;
      list.innerHTML = '';
      
      MS_COUNTIES.forEach(county => {
        const item = document.createElement('div');
        item.className = 'county-picker-item';
        item.dataset.county = county;
        item.innerHTML = `
          <div class="checkbox"></div>
          <span>${county}</span>
        `;
        item.addEventListener('click', (e) => {
          e.stopPropagation();
          this.toggleCounty(pickerId, county);
        });
        list.appendChild(item);
      });
      
      // Toggle dropdown on trigger click
      const trigger = document.getElementById(`county-trigger-${pickerId}`);
      trigger.addEventListener('click', (e) => {
        e.stopPropagation();
        const dropdown = document.getElementById(`county-dropdown-${pickerId}`);
        const isOpen = dropdown.classList.contains('open');
        // Close all other dropdowns
        document.querySelectorAll('.county-picker-dropdown').forEach(d => d.classList.remove('open'));
        document.querySelectorAll('.county-picker-trigger').forEach(t => t.classList.remove('active'));
        if (!isOpen) {
          dropdown.classList.add('open');
          trigger.classList.add('active');
          document.getElementById(`county-search-${pickerId}`).focus();
        }
      });
      
      // Search within dropdown
      const searchInput = document.getElementById(`county-search-${pickerId}`);
      searchInput.addEventListener('input', (e) => {
        const q = e.target.value.toLowerCase();
        list.querySelectorAll('.county-picker-item').forEach(item => {
          const countyVal = item.dataset.county || '';
          const match = countyVal.toLowerCase().includes(q);
          item.classList.toggle('hidden-item', !match);
        });
      });
      searchInput.addEventListener('click', e => e.stopPropagation());
    });
    
    // Close dropdowns when clicking outside
    document.addEventListener('click', () => {
      document.querySelectorAll('.county-picker-dropdown').forEach(d => d.classList.remove('open'));
      document.querySelectorAll('.county-picker-trigger').forEach(t => t.classList.remove('active'));
    });
  },
  
  /**
   * Toggle a county in a picker
   */
  toggleCounty(pickerId, county) {
    let stateRef;
    if (pickerId === 'main') stateRef = state.selectedCounties;
    else if (pickerId === 'grants') stateRef = state.grantsCounties;
    else if (pickerId === 'profile') stateRef = state.userProfile.counties;
    
    const idx = stateRef.indexOf(county);
    if (idx >= 0) {
      stateRef.splice(idx, 1);
    } else {
      stateRef.push(county);
    }
    this.updateCountyPicker(pickerId);
    this.onCountyChange(pickerId);
  },
  
  /**
   * Select all counties in a picker
   */
  countySelectAll(pickerId) {
    if (pickerId === 'main') state.selectedCounties = [...MS_COUNTIES];
    else if (pickerId === 'grants') state.grantsCounties = [...MS_COUNTIES];
    else if (pickerId === 'profile') state.userProfile.counties = [...MS_COUNTIES];
    
    this.updateCountyPicker(pickerId);
    this.onCountyChange(pickerId);
  },
  
  /**
   * Clear all counties in a picker
   */
  countyClearAll(pickerId) {
    if (pickerId === 'main') state.selectedCounties = [];
    else if (pickerId === 'grants') state.grantsCounties = [];
    else if (pickerId === 'profile') state.userProfile.counties = [];
    
    this.updateCountyPicker(pickerId);
    this.onCountyChange(pickerId);
  },
  
  /**
   * Select a region's counties
   */
  countySelectRegion(pickerId, region) {
    let stateRef;
    if (pickerId === 'main') stateRef = state.selectedCounties;
    else if (pickerId === 'grants') stateRef = state.grantsCounties;
    else if (pickerId === 'profile') stateRef = state.userProfile.counties;
    
    // Convert to lowercase to match the keys in MS_REGIONS
    const searchRegion = region.toLowerCase();
    const regionCounties = MS_REGIONS[searchRegion] || [];
    const existing = new Set(stateRef);
    regionCounties.forEach(c => existing.add(c));
    
    if (pickerId === 'main') state.selectedCounties = [...existing];
    else if (pickerId === 'grants') state.grantsCounties = [...existing];
    else if (pickerId === 'profile') state.userProfile.counties = [...existing];
    
    this.updateCountyPicker(pickerId);
    this.onCountyChange(pickerId);
  },
  
  /**
   * Update a picker's visual state (checkmarks + trigger chips)
   */
  updateCountyPicker(pickerId) {
    let selected;
    if (pickerId === 'main') selected = state.selectedCounties;
    else if (pickerId === 'grants') selected = state.grantsCounties;
    else if (pickerId === 'profile') selected = state.userProfile.counties;
    
    // Update checkmarks
    const list = document.getElementById(`county-list-${pickerId}`);
    list.querySelectorAll('.county-picker-item').forEach(item => {
      const isChecked = selected.includes(item.dataset.county);
      item.classList.toggle('checked', isChecked);
      item.querySelector('.checkbox').textContent = isChecked ? '✓' : '';
    });
    
    // Update trigger display
    const trigger = document.getElementById(`county-trigger-${pickerId}`);
    if (selected.length === 0) {
      trigger.innerHTML = '<span class="county-picker-placeholder">📍 All Counties</span>';
    } else if (selected.length <= 3) {
      trigger.innerHTML = selected.map(c => 
        `<span class="county-chip">${c} <span class="remove-chip" onclick="event.stopPropagation(); ui.toggleCounty('${pickerId}', '${c}')">&times;</span></span>`
      ).join('');
    } else {
      trigger.innerHTML = `
        ${selected.slice(0, 2).map(c => 
          `<span class="county-chip">${c} <span class="remove-chip" onclick="event.stopPropagation(); ui.toggleCounty('${pickerId}', '${c}')">&times;</span></span>`
        ).join('')}
        <span class="county-chip">+${selected.length - 2} more</span>
      `;
    }
  },
  
  /**
   * Update home dashboard stats
   */
  updateStats() {
    const grantsArray = (typeof GRANT_OPPORTUNITIES !== 'undefined' ? GRANT_OPPORTUNITIES : []);
    const stats = {
      nonprofits: 18450,
      foundations: MS_FOUNDATIONS.length, // Count all curated entries
      grants: grantsArray.length,
      deadlines: grantsArray.filter(g => {
        const dDate = parseDate(g.deadline);
        if (!dDate) return false;
        const now = new Date();
        const fortyFiveDaysLater = new Date();
        fortyFiveDaysLater.setDate(now.getDate() + 45);
        return dDate >= now && dDate <= fortyFiveDaysLater;
      }).length
    };

    console.log('Calculating stats:', stats);

    document.querySelectorAll('.stat-value').forEach(el => {
      const targetKey = el.getAttribute('data-stat');
      if (targetKey && stats[targetKey] !== undefined) {
        el.setAttribute('data-target', stats[targetKey]);
        // Also update data-target for countdown-count if it's the deadlines stat
        if (targetKey === 'deadlines' && el.id === 'countdown-count') {
          el.setAttribute('data-target', stats[targetKey]);
        }
      }
    });

    this.animateStats();
  },

  /**
   * Stat counter animation
   */
  animateStats() {
    const stats = document.querySelectorAll('.stat-value');
    stats.forEach(stat => {
      const target = parseInt(stat.getAttribute('data-target') || '0');
      if (isNaN(target) || target === 0) {
        stat.textContent = '0';
        return;
      }
      
      const duration = 1500;
      const startTime = performance.now();
      
      const update = (now) => {
        const elapsed = now - startTime;
        const progress = Math.min(elapsed / duration, 1);
        const ease = progress === 1 ? 1 : 1 - Math.pow(2, -10 * progress);
        const current = Math.floor(ease * target);
        stat.textContent = current.toLocaleString();
        if (progress < 1) requestAnimationFrame(update);
        else stat.textContent = target.toLocaleString();
      };
      requestAnimationFrame(update);
    });
  },

  
  /**
   * Handle county selection change — re-render relevant content
   */
  onCountyChange(pickerId) {
    if (pickerId === 'main') {
      this.renderFeaturedFoundations();
      this.renderGrantPreview();
      // Only trigger API search if there's an actual API-filterable query
      // (county filtering is local-only, ProPublica doesn't support it)
      if (state.query || state.selectedNTEE || state.selectedCCode) {
        this.performSearch();
      }
    } else {
      this.renderGrantOpportunities();
    }
  },
  
  /**
   * Bind all event listeners
   */
  bindEvents() {
    // Search
    const searchInput = document.getElementById('search-input');
    const searchBtn = document.getElementById('search-btn');
    const nteeFilter = document.getElementById('ntee-filter');
    const cCodeFilter = document.getElementById('ccode-filter');
    
    let debounceTimer;
    searchInput.addEventListener('input', (e) => {
      const clearBtn = document.getElementById('clear-search-btn');
      if (clearBtn) clearBtn.style.display = e.target.value ? 'flex' : 'none';

      clearTimeout(debounceTimer);
      debounceTimer = setTimeout(() => {
        state.query = e.target.value.trim();
        if (state.query.length >= 2 || state.query.length === 0) {
          state.currentPage = 0;
          this.performSearch();
        }
      }, DEBOUNCE_MS);
    });

    const clearBtn = document.getElementById('clear-search-btn');
    if (clearBtn) {
      clearBtn.addEventListener('click', () => {
        searchInput.value = '';
        state.query = '';
        clearBtn.style.display = 'none';
        state.currentPage = 0;
        this.performSearch();
      });
    }
    
    searchInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        clearTimeout(debounceTimer);
        state.query = searchInput.value.trim();
        state.currentPage = 0;
        this.performSearch();
      }
    });
    
    searchBtn.addEventListener('click', () => {
      clearTimeout(debounceTimer);
      state.query = searchInput.value.trim();
      state.currentPage = 0;
      this.performSearch();
    });

    /* Project Spark Archived
    const sparkBtn = document.getElementById('spark-search-btn');
    const sparkInput = document.getElementById('spark-input');
    if (sparkBtn && sparkInput) {
      sparkBtn.addEventListener('click', () => this.runProjectSpark());
      sparkInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') this.runProjectSpark();
      });
    }
    */
    
    nteeFilter.addEventListener('change', (e) => {
      state.selectedNTEE = e.target.value || null;
      state.currentPage = 0;
      this.performSearch();
    });
    
    cCodeFilter.addEventListener('change', (e) => {
      state.selectedCCode = e.target.value || null;
      // Sync the toggle switch if the dropdown is used manually
      const fundersToggle = document.getElementById('funders-only-toggle');
      if (fundersToggle) fundersToggle.checked = (state.selectedCCode === '92');
      
      state.currentPage = 0;
      this.performSearch();
    });
    
    // Funders Only Toggle (Lock to 990-PF)
    const fundersToggle = document.getElementById('funders-only-toggle');
    if (fundersToggle) {
      fundersToggle.addEventListener('change', (e) => {
        const isFundersOnly = e.target.checked;
        
        if (isFundersOnly) {
          state.selectedCCode = '92';
          cCodeFilter.value = '92';
        } else {
          state.selectedCCode = null;
          cCodeFilter.value = '';
        }
        
        state.currentPage = 0;
        this.performSearch();
      });
    }
    
    // View toggle
    document.getElementById('view-table').addEventListener('click', () => {
      state.viewMode = 'table';
      this.updateViewToggle();
      this.renderResults();
    });
    
    document.getElementById('view-cards').addEventListener('click', () => {
      state.viewMode = 'cards';
      this.updateViewToggle();
      this.renderResults();
    });
    
    // Nav buttons
    document.getElementById('nav-home').addEventListener('click', () => this.showSection('home'));
    document.getElementById('nav-grants').addEventListener('click', async () => {
      try {
        this.showSection('grants');
        await this.renderGrantOpportunities();
      } catch (err) {
        console.error('Navigation to grants failed:', err);
      }
    });
    document.getElementById('nav-saved').addEventListener('click', () => {
      try {
        this.showSection('saved');
        this.renderSavedOrgs();
      } catch (err) {
        console.error('Navigation to saved failed:', err);
      }
    });
    document.getElementById('nav-workspace').addEventListener('click', () => this.showSection('workspace'));
    
    // Modal close
    document.getElementById('modal-overlay').addEventListener('click', (e) => {
      if (e.target === e.currentTarget) this.closeModal();
    });
    document.getElementById('modal-close').addEventListener('click', () => this.closeModal());
    
    // Profile Modal
    const navProfile = document.getElementById('nav-profile');
    if (navProfile) {
      navProfile.addEventListener('click', () => this.openProfileModal());
    }
    const profileOverlay = document.getElementById('profile-modal');
    if (profileOverlay) {
      profileOverlay.addEventListener('click', (e) => {
        if (e.target === e.currentTarget) this.closeProfileModal();
      });
    }
    const profileClose = document.getElementById('profile-modal-close');
    if (profileClose) profileClose.addEventListener('click', () => this.closeProfileModal());
    
    const saveProfileBtn = document.getElementById('save-profile-btn');
    if (saveProfileBtn) saveProfileBtn.addEventListener('click', () => this.saveProfile());
    
    // Keyboard
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') this.closeModal();
    });
  },

  /**
   * Reset all search filters to default
   */
  resetFilters() {
    state.query = '';
    state.selectedNTEE = null;
    state.selectedCCode = null;
    state.currentPage = 0;
    
    // Reset UI elements
    const searchInput = document.getElementById('search-input');
    const nteeFilter = document.getElementById('ntee-filter');
    const cCodeFilter = document.getElementById('ccode-filter');
    const fundersToggle = document.getElementById('funders-only-toggle');
    
    if (searchInput) searchInput.value = '';
    if (nteeFilter) nteeFilter.value = '';
    if (cCodeFilter) cCodeFilter.value = '';
    if (fundersToggle) fundersToggle.checked = false;
    
    // Clear category card selections
    document.querySelectorAll('.category-card').forEach(c => c.classList.remove('active'));
    
    // Return to home section
    this.showSection('home');
    this.renderCategoryCards();
    this.renderFeaturedFoundations();
  },

  /**
   * Filter for high-impact foundations only
   * Uses a smarter sweep to find both Private Foundations and 
   * Community/Public Grantmakers.
   */
  filterMajorFoundations() {
    this.resetFilters();
    
    // Smart Query: Search for "Foundation" but DON'T lock to 990-PF 
    // unless the user specifically toggles it. This finds the 
    // Community Foundations and huge 501c3 grantmakers too.
    state.query = 'Foundation';
    
    // Update UI
    const searchInput = document.getElementById('search-input');
    if (searchInput) {
      searchInput.value = 'Foundation';
      const clearBtn = document.getElementById('clear-search-btn');
      if (clearBtn) clearBtn.style.display = 'flex';
    }
    
    this.performSearch();
  },

  /**
   * Run the Peer Explorer: Find funders for a specific nonprofit
   */
  runPeerExplorer(nonprofitName) {
    this.closeModal();
    this.showSection('grants');
    const searchInput = document.getElementById('search-input');
    const fundersToggle = document.getElementById('funders-only-toggle');
    const resultsTitle = document.getElementById('search-results-title');
    
    if (searchInput) {
      searchInput.value = nonprofitName;
      state.query = nonprofitName;
    }
    
    if (fundersToggle) {
      fundersToggle.checked = true;
      state.selectedCCode = '92';
    }

    if (resultsTitle) {
      resultsTitle.textContent = `Foundations Funding: ${nonprofitName}`;
    }

    showToast(`Scanning records for ${nonprofitName} funders...`, 'success');
    
    state.currentPage = 0;
    this.performSearch();
  },
  
  /**
   * Render NTEE category cards
   */
  renderCategoryCards() {
    const grid = document.getElementById('category-grid');
    grid.innerHTML = '';
    
    Object.entries(NTEE_GROUPS).forEach(([id, group]) => {
      const card = document.createElement('div');
      card.className = 'category-card';
      card.style.setProperty('--cat-color', group.color);
      card.dataset.nteeId = id;
      card.innerHTML = `
        <div class="category-icon">${group.icon}</div>
        <div class="category-name">${group.name}</div>
        <div class="category-desc">${group.description}</div>
      `;
      
      card.addEventListener('click', () => {
        // Toggle category
        const wasActive = card.classList.contains('active');
        document.querySelectorAll('.category-card').forEach(c => c.classList.remove('active'));
        
        if (wasActive) {
          state.selectedNTEE = null;
          document.getElementById('ntee-filter').value = '';
        } else {
          card.classList.add('active');
          state.selectedNTEE = id;
          document.getElementById('ntee-filter').value = id;
        }
        
        state.currentPage = 0;
        this.performSearch();
      });
      grid.appendChild(card);
    });
  },
  
  /**
   * Project Spark Helpers
   */
  setSpark(text) {
    const input = document.getElementById('spark-input');
    if (input) input.value = text;
  },

  runProjectSpark() {
    const input = document.getElementById('spark-input');
    if (!input || !input.value.trim()) return;

    const query = input.value.trim();
    this.showSection('grants');
    
    // Logic: Pull keywords (education, youth, health, etc)
    // We'll perform a broad search but boost results that match the spark
    state.query = query;
    const searchInput = document.getElementById('search-input');
    if (searchInput) searchInput.value = query;

    showToast(`Generating ideas for: "${query}"`, 'success');
    
    state.currentPage = 0;
    this.performSearch();
  },
  
  /**
   * Render featured Mississippi foundations
   */
  renderFeaturedFoundations(categoryFilter = null) {
    const grid = document.getElementById('featured-grid');
    grid.innerHTML = '';
    
    let foundations = MS_FOUNDATIONS.filter(f => f.featured);
    if (categoryFilter) {
      foundations = MS_FOUNDATIONS.filter(f => f.category === categoryFilter);
    }
    
    // Apply county filter (multi-select: match ANY selected county)
    if (state.selectedCounties.length > 0) {
      foundations = foundations.filter(f => {
        const counties = resolveCounties(f.geoFocus);
        return state.selectedCounties.some(sc => counties.includes(sc));
      });
    }
    
    if (foundations.length === 0) {
      const countyText = state.selectedCounties.length <= 3
        ? state.selectedCounties.join(', ') + ' County'
        : `${state.selectedCounties.length} selected counties`;
      grid.innerHTML = `
        <div class="empty-state" style="grid-column: 1 / -1;">
          <div class="icon">📍</div>
          <h3>No foundations found for ${countyText}</h3>
          <p>Try selecting different counties or clear the county filter.</p>
        </div>
      `;
      return;
    }
    
    foundations.forEach(f => {
      grid.appendChild(this.renderFoundationCard(f));
    });
  },

  renderFoundationCard(f) {
    const card = document.createElement('div');
    card.className = 'featured-card';
    const isShadow = f.isShadow || false;
    const isTracked = !!state.workspace.tracked[f.ein || f.id];
    const isSaved = state.savedOrgs.some(s => s.ein == f.ein);
    
    let matchBadgeHTML = '';
    let matchQuality = { label: 'Analyzing...', color: '#6b7280', icon: '🤖' };
    
    if (f.matchScore !== undefined) {
      matchQuality = this.getMatchQuality(f.matchScore);
      const reasonsHTML = (f.matchReasons || []).map(r => `<div class="match-reason-item"><span>${r}</span></div>`).join('');
      
      matchBadgeHTML = `
        <div class="smart-match-container">
          <div class="smart-match-header">
            <div class="smart-match-label">${matchQuality.icon} ${matchQuality.label}</div>
            <div class="smart-match-score">${Math.round(f.matchScore)}% Match</div>
          </div>
          <div class="match-progress-bg">
            <div class="match-progress-fill" style="width: ${f.matchScore}%; background: ${matchQuality.color};"></div>
          </div>
          ${reasonsHTML ? `<div class="match-reasons-list">${reasonsHTML}</div>` : ''}
        </div>
      `;
    }
    
    card.innerHTML = `
      ${isShadow ? `
        <div class="shadow-registry-badge">
          <i>🕵️</i> Shadow Registry Record
        </div>
      ` : ''}
      <div class="featured-card-header">
        <div class="featured-card-name">${f.name}</div>
        <span class="featured-card-type">${f.type}</span>
      </div>
      ${matchBadgeHTML}
      <div class="featured-card-mission">${f.mission}</div>
      <div class="featured-card-meta">
        <span class="meta-tag location">Location: ${f.city}, MS</span>
        ${f.grantRange ? `<span class="meta-tag money">Amount: ${f.grantRange}</span>` : ''}
        <span class="meta-tag">Focus: ${f.geoFocus}</span>
      </div>
      <div class="focus-tags" style="margin-top: 12px;">
        ${(f.focusAreas || []).map(a => `<span class="focus-tag">${a}</span>`).join('')}
      </div>
      <div class="featured-card-actions">
        <button class="btn-sm primary" onclick="ui.viewOrgDetail('${f.ein}')">View 990 Data</button>
        ${f.applyUrl ? `<a href="${f.applyUrl}" target="_blank" class="btn-sm" style="background: var(--accent-blue-dim); color: var(--accent-blue); border-color: var(--accent-blue);">Apply / Portal</a>` : ''}
        <button class="btn-sm ${isSaved ? 'saved' : ''}" onclick="ui.toggleSave('${f.ein}', '${f.name.replace(/'/g, "\\'")}', '${f.city}', '${f.type}', event)">
          ${isSaved ? '★ Saved' : '☆ Save'}
        </button>
        <button class="btn-icon ${isTracked ? 'active' : ''}" title="${isTracked ? 'Stop Tracking' : 'Add to Workspace Pipeline'}" onclick="ui.toggleTrackGrant('${f.ein || f.id}', '${f.name.replace(/'/g, "\\'")}', '${f.funder || f.name}', event)">
          📈
        </button>
        <button class="btn-icon ${!!state.workspace.notes[f.ein || f.id] ? 'active' : ''}" title="Manage Internal Intelligence" onclick="ui.openNotesModal('${f.ein || f.id}', '${f.name.replace(/'/g, "\\'")}')">
          📝
        </button>
      </div>
    `;
    
    return card;
  },
  
  /**
   * Perform search and render results
   */
  async performSearch() {
    // County-only selection doesn't need an API call — county filtering is local-only
    const hasAPIFilter = state.query || state.selectedNTEE || state.selectedCCode;
    
    if (!hasAPIFilter) {
      // If only counties selected, just stay on home with filtered local data
      return;
    }
    
    // Show results section
    this.showSection('results');
    
    state.isLoading = true;
    this.renderLoading();
    this.renderActiveFilters();
    
    try {
      let data;
      try {
        data = await api.search(state.query, state.selectedNTEE, state.selectedCCode, state.currentPage);
      } catch (apiErr) {
        console.warn('API Failed, switching to local database fallback...', apiErr);
        data = this.searchLocalDatabase(state.query, state.selectedNTEE);
      }
      
      state.organizations = data.organizations || [];
      state.totalResults = data.total_results || 0;
      state.numPages = data.num_pages || 0;
      state.currentPage = data.cur_page || 0;
      
      state.isLoading = false;
      this.renderResults();
      this.renderPagination();
      this.updateResultsInfo();
    } catch (err) {
      state.isLoading = false;
      this.renderError('Critical Error: ' + (err.message || 'Unknown error'));
    }
  },

  /**
   * Fallback for when API is blocked — searches the curated MS_FOUNDATIONS database
   */
  searchLocalDatabase(query, nteeId) {
    const q = query ? query.toLowerCase() : '';
    
    const filtered = MS_FOUNDATIONS.filter(f => {
      const matchQuery = !q || 
        (f.name && f.name.toLowerCase().includes(q)) || 
        (f.mission && f.mission.toLowerCase().includes(q)) ||
        (f.focusAreas && f.focusAreas.some(a => a && a.toLowerCase().includes(q)));
      
      const matchNTEE = !nteeId || (f.nteeCode && f.nteeCode.startsWith(nteeId));
      
      return matchQuery && matchNTEE;
    });

    return {
      organizations: filtered.slice(0, 50), // Return top 50
      total_results: filtered.length,
      num_pages: Math.ceil(filtered.length / 50),
      cur_page: 0
    };
  },
  
  /**
   * Render active filter chips
   */
  renderActiveFilters() {
    const container = document.getElementById('active-filters');
    container.innerHTML = '';
    
    const filters = [];
    if (state.query) filters.push({ label: `"${state.query}"`, type: 'query' });
    if (state.selectedNTEE) {
      // Map alphabetical code to descriptive label
      const letterMap = { 'A':'Arts', 'B':'Education', 'C':'Env.', 'E':'Health', 'P':'Human Services', 'Q':'Intl', 'T':'Philanthropy', 'X':'Religion', 'Y':'Mutual', 'Z':'Other' };
      filters.push({ label: letterMap[state.selectedNTEE] || `Category ${state.selectedNTEE}`, type: 'ntee' });
    }
    if (state.selectedCCode) filters.push({ label: `501(c)(${state.selectedCCode})`, type: 'ccode' });
    if (state.selectedCounties.length > 0) {
      const countyLabel = state.selectedCounties.length <= 2
        ? state.selectedCounties.map(c => c + ' Co.').join(', ')
        : `${state.selectedCounties.length} counties`;
      filters.push({ label: `📍 ${countyLabel}`, type: 'county' });
    }
    filters.push({ label: '📍 Mississippi', type: 'state', permanent: true });
    
    filters.forEach(f => {
      const chip = document.createElement('span');
      chip.className = 'active-filter';
      chip.innerHTML = `${f.label}${f.permanent ? '' : ` <span class="remove" onclick="ui.removeFilter('${f.type}')">&times;</span>`}`;
      container.appendChild(chip);
    });
    
    if (filters.length > 1) {
      const clear = document.createElement('span');
      clear.className = 'clear-all';
      clear.textContent = 'Clear all';
      clear.addEventListener('click', () => this.clearFilters());
      container.appendChild(clear);
    }
  },
  
  removeFilter(type) {
    if (type === 'query') {
      state.query = '';
      document.getElementById('search-input').value = '';
    } else if (type === 'ntee') {
      state.selectedNTEE = null;
      document.getElementById('ntee-filter').value = '';
      document.querySelectorAll('.category-card').forEach(c => c.classList.remove('active'));
    } else if (type === 'ccode') {
      state.selectedCCode = null;
      document.getElementById('ccode-filter').value = '';
      const fundersToggle = document.getElementById('funders-only-toggle');
      if (fundersToggle) fundersToggle.checked = false;
    } else if (type === 'county') {
      state.selectedCounties = [];
      this.updateCountyPicker('main');
      this.renderFeaturedFoundations();
      this.renderGrantPreview();
    }
    state.currentPage = 0;
    
    // Go home if no API-filterable filters remain
    if (!state.query && !state.selectedNTEE && !state.selectedCCode) {
      this.showSection('home');
    } else {
      this.performSearch();
    }
  },
  
  showSection(sectionId, pushHistory = true) {
    const sections = ['home', 'results', 'saved', 'grants', 'workspace'];
    
    // Track history for UI back button
    if (pushHistory && sectionId !== state.activeSection) {
      history.pushState({ section: sectionId }, '', `#${sectionId}`);
      if (state.history[state.history.length - 1] !== sectionId) {
        state.history.push(sectionId);
      }
    }

    state.activeSection = sectionId;
    
    // Hide all
    sections.forEach(id => {
      const el = document.getElementById(`${id}-section`);
      if (el) el.classList.add('hidden');
    });
    
    // Show target
    const target = document.getElementById(`${sectionId}-section`);
    if (target) target.classList.remove('hidden');
    
    // Exception: home uses a wrapper for multiple sections
    const homeSections = document.getElementById('home-sections');
    if (homeSections) {
      homeSections.classList.toggle('hidden', sectionId !== 'home');
    }
    
    // Scroll to top
    window.scrollTo({ top: 0, behavior: 'smooth' });

    // Show/Hide Global Back Button
    const backBtn = document.getElementById('global-back-btn');
    if (backBtn) {
      backBtn.classList.toggle('hidden', sectionId === 'home');
    }
    
    // Update nav active state
    document.querySelectorAll('.nav-btn').forEach(btn => btn.classList.remove('active'));
    if (sectionId === 'home') document.getElementById('nav-home').classList.add('active');
    if (sectionId === 'grants') document.getElementById('nav-grants').classList.add('active');
    if (sectionId === 'saved') document.getElementById('nav-saved').classList.add('active');
    if (sectionId === 'workspace') document.getElementById('nav-workspace').classList.add('active');

    if (sectionId === 'home') {
      this.renderFeaturedFoundations();
      this.renderTopMatches();
      this.renderDeadlineCountdown();
    } else if (sectionId === 'saved') {
      this.renderSavedOrgs();
    } else if (sectionId === 'grants') {
      this.renderGrantOpportunities();
    } else if (sectionId === 'workspace') {
      this.renderWorkspace();
    }
  },

  goBack() {
    if (state.history.length > 1) {
      state.history.pop(); // Remove current
      const prev = state.history.pop(); // Get previous
      this.showSection(prev || 'home');
    } else {
      this.showSection('home');
    }
  },
  
  clearFilters() {
    state.query = '';
    state.selectedNTEE = null;
    state.selectedCCode = null;
    state.selectedCounties = [];
    state.currentPage = 0;
    document.getElementById('search-input').value = '';
    document.getElementById('ntee-filter').value = '';
    document.getElementById('ccode-filter').value = '';
    const fundersToggle = document.getElementById('funders-only-toggle');
    if (fundersToggle) fundersToggle.checked = false;
    this.updateCountyPicker('main');
    document.querySelectorAll('.category-card').forEach(c => c.classList.remove('active'));
    this.renderFeaturedFoundations();
    this.renderGrantPreview();
    this.showSection('home');
  },
  
  /**
   * Render results in table or card view
   */
  renderResults() {
    const tableContainer = document.getElementById('results-table-container');
    const cardsContainer = document.getElementById('results-cards-container');
    
    if (state.organizations.length === 0 && !state.isLoading) {
      tableContainer.classList.add('hidden');
      cardsContainer.classList.add('hidden');
      const emptyState = document.getElementById('results-empty');
      emptyState.classList.remove('hidden');
      
      const debugText = `Q="${state.query || ''}", NTEE="${state.selectedNTEE || ''}", Code="${state.selectedCCode || ''}"`;
      const emptyMsg = emptyState.querySelector('p');
      if (emptyMsg) {
        emptyMsg.innerHTML = `No organizations found for your search. <br><small style="color:var(--text-muted); font-family:monospace;">Debug: ${debugText}</small>`;
      }
      return;
    }
    
    document.getElementById('results-empty').classList.add('hidden');
    
    if (state.viewMode === 'table') {
      tableContainer.classList.remove('hidden');
      cardsContainer.classList.add('hidden');
      this.renderTableView();
    } else {
      tableContainer.classList.add('hidden');
      cardsContainer.classList.remove('hidden');
      this.renderCardsView();
    }
  },
  
  /**
   * Render table view
   */
  renderTableView() {
    const tbody = document.getElementById('results-tbody');
    tbody.innerHTML = '';
    
    state.organizations.forEach(org => {
      const isSaved = state.savedOrgs.some(s => s.ein == org.ein);
      const formType = getFormTypeLabel(org.subseccd);
      const nteeLabel = org.ntee_code ? getNTEELabel(org.ntee_code) : 'N/A';
      
      // Calculate match score if profile exists
      const match = this.calculateMatchScore({ 
        geoFocus: (org.city || '') + ', MS', 
        focusAreas: org.ntee_code ? [org.ntee_code] : [] 
      });
      const matchHTML = match.score >= 50 ? `<div class="match-badge ${match.score >= 80 ? 'match-high' : 'match-med'}" style="font-size:10px; padding:2px 6px; margin-top:4px; max-width: fit-content;">${match.score}% Match</div>` : '';

      const tr = document.createElement('tr');
      tr.innerHTML = `
        <td>
          <div class="org-name-cell">
            <span class="org-name">${org.name || 'Unknown'}</span>
            ${org.sub_name ? `<span class="org-subname">${org.sub_name}</span>` : ''}
            ${matchHTML}
          </div>
        </td>
        <td class="org-location">${org.city ? `${org.city}, ${org.state || 'MS'}` : org.state || 'MS'}</td>
        <td><span class="ntee-badge">${nteeLabel}</span></td>
        <td>${formatEIN(org.ein || org.strein)}</td>
        <td><span class="subsection-badge ${formType.class}">${formType.label}</span></td>
        <td>
          <button class="btn-sm ${isSaved ? 'saved' : ''}" onclick="ui.toggleSave('${org.ein}', '${(org.name || '').replace(/'/g, "\\'")}', '${(org.city || '').replace(/'/g, "\\'")}', '${formType.label}', event)">
            ${isSaved ? '★' : '☆'}
          </button>
        </td>
      `;
      
      tr.addEventListener('click', (e) => {
        if (e.target.closest('button')) return;
        this.viewOrgDetail(org.ein || org.strein?.replace(/-/g, ''));
      });
      
      tbody.appendChild(tr);
    });
  },
  
  /**
   * Render cards view
   */
  renderCardsView() {
    const container = document.getElementById('results-cards-container');
    container.innerHTML = '';
    
    state.organizations.forEach(org => {
      const isSaved = state.savedOrgs.some(s => s.ein == org.ein);
      const formType = getFormTypeLabel(org.subseccd);
      const nteeLabel = org.ntee_code ? getNTEELabel(org.ntee_code) : 'N/A';
      
      const curated = MS_FOUNDATIONS.find(f => f.ein === String(org.ein));
      let curatedHTML = '';
      if (curated) {
        curatedHTML = `
          <div style="margin-top: 10px; padding-top: 10px; border-top: 1px solid var(--border-subtle);">
            <div style="font-size: 11px; font-weight: 700; color: var(--accent-gold); margin-bottom: 4px; text-transform: uppercase; letter-spacing: 0.5px;">⭐ MS Engine Curated</div>
            <p style="font-size: 12px; color: var(--text-secondary); margin-bottom: 8px; line-height: 1.4;">${curated.mission || curated.description}</p>
            <div class="focus-tags">
              <span class="focus-tag" style="background: var(--accent-emerald-dim); color: var(--accent-emerald); font-size: 10px;">🎯 ${curated.geoFocus}</span>
              ${(curated.focusAreas || []).slice(0, 3).map(a => `<span class="focus-tag" style="font-size: 10px;">${a}</span>`).join('')}
            </div>
          </div>
        `;
      }

      const card = document.createElement('div');
      card.className = 'result-card';
      
      card.innerHTML = `
        <div class="result-card-header">
          <div class="result-card-name">${org.name || 'Unknown'}</div>
          <button class="btn-sm ${isSaved ? 'saved' : ''}" onclick="ui.toggleSave('${org.ein}', '${(org.name || '').replace(/'/g, "\\'")}', '${(org.city || '').replace(/'/g, "\\'")}', '${formType.label}', event); event.stopPropagation();">
            ${isSaved ? '★ Saved' : '☆ Save'}
          </button>
        </div>
        ${org.sub_name ? `<div style="font-size:12px;color:var(--text-tertiary);margin-bottom:4px;">${org.sub_name}</div>` : ''}
        <div class="result-card-location">📍 ${org.city ? `${org.city}, ${org.state || 'MS'}` : 'Mississippi'}</div>
        <div class="result-card-badges">
          <span class="ntee-badge">${nteeLabel}</span>
          <span class="subsection-badge ${formType.class}">${formType.label}</span>
          <span class="meta-tag">EIN: ${formatEIN(org.ein || org.strein)}</span>
        </div>
        ${curatedHTML}
      `;
      
      card.addEventListener('click', (e) => {
        if (e.target.closest('button')) return;
        this.viewOrgDetail(org.ein || (org.strein ? org.strein.replace(/-/g, '') : null));
      });
      
      container.appendChild(card);
    });
  },
  
  /**
   * Show loading skeleton
   */
  renderLoading() {
    const tableContainer = document.getElementById('results-table-container');
    const cardsContainer = document.getElementById('results-cards-container');
    document.getElementById('results-empty').classList.add('hidden');
    
    const skeletonHTML = Array(8).fill(0).map(() => `
      <div class="skeleton-row">
        <div class="skeleton-lines">
          <div class="skeleton skeleton-line long"></div>
          <div class="skeleton skeleton-line short"></div>
        </div>
      </div>
    `).join('');
    
    if (state.viewMode === 'table') {
      tableContainer.classList.remove('hidden');
      cardsContainer.classList.add('hidden');
      document.getElementById('results-tbody').innerHTML = `
        <tr><td colspan="6" style="padding:0;">${skeletonHTML}</td></tr>
      `;
    } else {
      cardsContainer.classList.remove('hidden');
      tableContainer.classList.add('hidden');
      cardsContainer.innerHTML = Array(6).fill(0).map(() => `
        <div class="result-card" style="min-height:120px;">
          <div class="skeleton skeleton-line long" style="height:16px;margin-bottom:8px;"></div>
          <div class="skeleton skeleton-line medium" style="height:12px;margin-bottom:12px;"></div>
          <div class="skeleton skeleton-line short" style="height:24px;"></div>
        </div>
      `).join('');
    }
  },
  
  /**
   * Render error state
   */
  renderError(message) {
    const container = document.getElementById('results-table-container');
    container.classList.remove('hidden');
    document.getElementById('results-cards-container').classList.add('hidden');
    document.getElementById('results-tbody').innerHTML = `
      <tr>
        <td colspan="6">
          <div class="empty-state">
            <div class="icon">⚠️</div>
            <h3>Error</h3>
            <p>${message}</p>
          </div>
        </td>
      </tr>
    `;
  },
  
  /**
   * Update results info bar
   */
  updateResultsInfo() {
    const info = document.getElementById('results-info');
    let filterText = '';
    
    if (state.query) filterText += ` for "<strong>${state.query}</strong>"`;
    if (state.selectedNTEE) {
      const nteeSelect = document.getElementById('ntee-filter');
      let categoryName = 'Selected Category';
      
      if (nteeSelect && nteeSelect.selectedIndex !== -1 && nteeSelect.options[nteeSelect.selectedIndex]) {
        categoryName = nteeSelect.options[nteeSelect.selectedIndex].text;
      } else if (typeof NTEE_GROUPS !== 'undefined' && NTEE_GROUPS[state.selectedNTEE]) {
        categoryName = NTEE_GROUPS[state.selectedNTEE].name;
      }
      
      filterText += ` in <strong>${categoryName}</strong>`;
    }
    if (state.selectedCCode === '92') {
      filterText += ` (<strong>Funders Only</strong>)`;
    }

    if (state.totalResults > 0) {
      const start = state.currentPage * RESULTS_PER_PAGE + 1;
      const end = Math.min(start + state.organizations.length - 1, state.totalResults);
      info.innerHTML = `Showing <strong>${start}-${end}</strong> of <strong>${state.totalResults.toLocaleString()}</strong> organizations${filterText}`;
    } else {
      info.innerHTML = `No organizations found${filterText}`;
    }
  },
  
  /**
   * Render pagination controls
   */
  renderPagination() {
    const container = document.getElementById('pagination');
    container.innerHTML = '';
    
    if (state.numPages <= 1) return;
    
    // Previous button
    const prevBtn = document.createElement('button');
    prevBtn.className = 'page-btn';
    prevBtn.textContent = '← Prev';
    prevBtn.disabled = state.currentPage === 0;
    prevBtn.addEventListener('click', () => {
      state.currentPage--;
      this.performSearch();
      window.scrollTo({ top: document.querySelector('.results-section').offsetTop - 80, behavior: 'smooth' });
    });
    container.appendChild(prevBtn);
    
    // Page numbers
    const maxVisible = 5;
    let startPage = Math.max(0, state.currentPage - Math.floor(maxVisible / 2));
    let endPage = Math.min(state.numPages - 1, startPage + maxVisible - 1);
    startPage = Math.max(0, endPage - maxVisible + 1);
    
    if (startPage > 0) {
      container.appendChild(this.createPageBtn(0));
      if (startPage > 1) {
        const dots = document.createElement('span');
        dots.className = 'page-info';
        dots.textContent = '…';
        container.appendChild(dots);
      }
    }
    
    for (let i = startPage; i <= endPage; i++) {
      container.appendChild(this.createPageBtn(i));
    }
    
    if (endPage < state.numPages - 1) {
      if (endPage < state.numPages - 2) {
        const dots = document.createElement('span');
        dots.className = 'page-info';
        dots.textContent = '…';
        container.appendChild(dots);
      }
      container.appendChild(this.createPageBtn(state.numPages - 1));
    }
    
    // Next button
    const nextBtn = document.createElement('button');
    nextBtn.className = 'page-btn';
    nextBtn.textContent = 'Next →';
    nextBtn.disabled = state.currentPage >= state.numPages - 1;
    nextBtn.addEventListener('click', () => {
      state.currentPage++;
      this.performSearch();
      window.scrollTo({ top: document.querySelector('.results-section').offsetTop - 80, behavior: 'smooth' });
    });
    container.appendChild(nextBtn);
  },
  
  createPageBtn(pageNum) {
    const btn = document.createElement('button');
    btn.className = `page-btn ${pageNum === state.currentPage ? 'active' : ''}`;
    btn.textContent = pageNum + 1;
    btn.addEventListener('click', () => {
      state.currentPage = pageNum;
      this.performSearch();
      window.scrollTo({ top: document.querySelector('.results-section').offsetTop - 80, behavior: 'smooth' });
    });
    return btn;
  },
  
  /**
   * View organization detail modal
   */
  async viewOrgDetail(ein) {
    ein = String(ein).replace(/-/g, '');
    
    const modal = document.getElementById('modal-overlay');
    modal.classList.add('open');
    document.body.style.overflow = 'hidden';
    
    // Show loading
    document.getElementById('modal-body').innerHTML = `
      <div class="loading-spinner">
        <div class="spinner"></div>
        <span class="loading-text">Loading 990 filing data...</span>
      </div>
    `;
    
    // Set header placeholder
    document.getElementById('modal-org-name').textContent = 'Loading...';
    document.getElementById('modal-org-subname').textContent = '';
    document.getElementById('modal-org-meta').innerHTML = '';
    
    try {
      let data;
      let org;
      let filingsWithData = [];
      let filingsWithout = [];

      // Check local database first for basic info
      const localOrg = MS_FOUNDATIONS.find(f => f.ein === ein || f.ein === formatEIN(ein).replace(/-/g, ''));
      
      try {
        const [orgData, grantsData] = await Promise.allSettled([
          api.getOrganization(ein),
          api.getGrants(ein)
        ]);

        if (orgData.status === 'fulfilled') {
          org = orgData.value.organization;
          filingsWithData = orgData.value.filings_with_data || [];
          filingsWithout = orgData.value.filings_without_data || [];
        } else {
          throw orgData.reason;
        }

        if (grantsData.status === 'fulfilled') {
          // Detect grants list under multiple possible API keys
          org.grants_data = grantsData.value.grants || grantsData.value.data || [];
        }
        
        // Enrich local data if available
        if (localOrg) {
          org.mission = localOrg.mission || org.mission;
          org.grantRange = localOrg.grantRange;
        }
      } catch (apiErr) {
        console.warn('API Detail call failed, checking local database...', apiErr);
        if (localOrg) {
          // Use local data as primary if API is down or missing this EIN
          org = {
            name: localOrg.name,
            ein: localOrg.ein,
            city: localOrg.city,
            state: 'MS',
            mission: localOrg.mission,
            ntee_code: localOrg.nteeCode,
            subseccd: localOrg.type.includes('Private') ? '92' : '3'
          };
          org.isLocalOnly = true;
          org.grantRange = localOrg.grantRange;
          org.focusAreas = localOrg.focusAreas;
        } else {
          throw apiErr; // No local data either, so rethrow
        }
      }
      
      state.selectedOrg = org;
      state.selectedOrgFilings = filingsWithData;
      
      this.renderOrgModal(org, filingsWithData, filingsWithout);
    } catch (err) {
      document.getElementById('modal-body').innerHTML = `
        <div class="empty-state">
          <div class="icon">⚠️</div>
          <h3>Unable to Load Detailed Data</h3>
          <p>We couldn't retrieve the full financial filings for EIN ${formatEIN(ein)} from our live data source. 
             This usually means the organization files on paper or hasn't updated its digital records yet.</p>
          <button class="btn" style="margin-top:20px" onclick="window.open('https://projects.propublica.org/nonprofits/organizations/${ein}', '_blank')">View on ProPublica Website</button>
        </div>
      `;
    }
  },
  
  /**
   * Render the full organization modal content
   */
  renderOrgModal(org, filingsWithData, filingsWithout) {
    // Header
    document.getElementById('modal-org-name').textContent = org.name || 'Unknown Organization';
    document.getElementById('modal-org-subname').textContent = org.sub_name || '';
    
    const formType = getFormTypeLabel(org.subseccd);
    const nteeLabel = org.ntee_code ? getNTEELabel(org.ntee_code) : 'N/A';
    const isSaved = state.savedOrgs.some(s => s.ein == org.ein);
    
    document.getElementById('modal-org-meta').innerHTML = `
      <span class="modal-meta-item"><span class="label">NTEE:</span> <span class="ntee-badge">${nteeLabel}</span></span>
      <div class="modal-actions-row" style="display:flex; gap:8px; margin-top:12px;">
        <button class="btn-sm ${isSaved ? 'saved' : ''}" id="modal-save-btn" onclick="ui.toggleSave('${org.ein}', '${(org.name || '').replace(/'/g, "\\'")}', '${(org.city || '').replace(/'/g, "\\'")}', '${formType.label}', event)">
          ${isSaved ? '★ Saved' : '☆ Save'}
        </button>
        ${org.subseccd == '3' ? `
          <button class="btn-sm explorer-btn" onclick="ui.runPeerExplorer('${(org.name || '').replace(/'/g, "\\'")}')">
            🕵️ Who Funds Them?
          </button>
        ` : ''}
      </div>
    `;
    
    // Body
    const body = document.getElementById('modal-body');
    
    // Tab Headers
    let html = `
      <div class="modal-tabs">
        <button class="modal-tab active" data-tab="summary">📋 Summary</button>
        <button class="modal-tab" data-tab="giving">📊 Giving History</button>
        <button class="modal-tab" data-tab="filings">📝 Recent Filings</button>
      </div>
      <div id="modal-tab-content" class="fade-in">
        ${this.renderOrgSummaryTab(org, filingsWithData)}
      </div>
    `;
    
    body.innerHTML = html;
    
    // Bind Tab Events
    const tabs = body.querySelectorAll('.modal-tab');
    tabs.forEach(tab => {
      tab.addEventListener('click', () => {
        tabs.forEach(t => t.classList.remove('active'));
        tab.classList.add('active');
        const tabName = tab.getAttribute('data-tab');
        const content = document.getElementById('modal-tab-content');
        
        content.classList.remove('fade-in');
        void content.offsetWidth; // Trigger reflow
        content.classList.add('fade-in');

        if (tabName === 'summary') {
          content.innerHTML = this.renderOrgSummaryTab(org, filingsWithData);
          if (filingsWithData.length >= 2) setTimeout(() => this.renderFinancialChart(filingsWithData), 50);
        }
        else if (tabName === 'giving') content.innerHTML = this.renderOrgGivingTab(org);
        else if (tabName === 'filings') content.innerHTML = this.renderOrgFilingsTab(filingsWithData, filingsWithout);
      });
    });

    // Initial chart load if on summary
    if (filingsWithData.length >= 2) {
      setTimeout(() => this.renderFinancialChart(filingsWithData), 100);
    }
  },

  renderOrgSummaryTab(org, filingsWithData) {
    let html = '';
    
    // Curated info if available
    const curatedInfo = MS_FOUNDATIONS.find(f => f.ein === String(org.ein));
    if (curatedInfo) {
      html += `
        <div class="modal-section" style="background: var(--accent-gold-dim); border: 1px solid rgba(245, 158, 11, 0.3); border-radius: var(--radius-lg); padding: 20px; margin-bottom:24px;">
          <div class="modal-section-title" style="color: var(--accent-gold);">⭐ Curated Foundation Info</div>
          <p style="color: var(--text-secondary); font-size: 14px; margin-bottom: 12px;">${curatedInfo.mission}</p>
          <div class="featured-card-meta">
            <span class="meta-tag money">💰 ${curatedInfo.grantRange}</span>
            <span class="meta-tag location">🎯 ${curatedInfo.geoFocus}</span>
          </div>
          <div class="focus-tags" style="margin-top: 12px;">
            ${(curatedInfo.focusAreas || []).map(a => `<span class="focus-tag">${a}</span>`).join('')}
          </div>
        </div>
      `;
    }

    // External links
    html += `
      <div class="modal-section">
        <div class="modal-section-title">🔗 External Links</div>
        <div class="external-links">
          <a href="https://projects.propublica.org/nonprofits/organizations/${org.ein}" target="_blank" class="ext-link">📊 ProPublica Explorer</a>
          ${org.guidestar_url ? `<a href="${org.guidestar_url}" target="_blank" class="ext-link">⭐ GuideStar</a>` : ''}
          <a href="https://www.google.com/search?q=${encodeURIComponent(org.name + ' Mississippi')}" target="_blank" class="ext-link">🔍 Google Search</a>
        </div>
      </div>
    `;
    
    // Financial summary from latest filing
    if (filingsWithData.length > 0) {
      const latest = filingsWithData[0];
      html += `
        <div class="modal-section">
          <div class="modal-section-title">💰 Financial Summary (${latest.tax_prd_yr})</div>
          <div class="financials-grid">
            <div class="financial-card">
              <div class="financial-label">Total Revenue</div>
              <div class="financial-value">${formatCurrency(latest.totrevenue)}</div>
            </div>
            <div class="financial-card">
              <div class="financial-label">Total Assets</div>
              <div class="financial-value">${formatCurrency(latest.totassetsend)}</div>
            </div>
            <div class="financial-card">
              <div class="financial-label">Grant Range (est.)</div>
              <div class="financial-value">${org.grantRange || curatedInfo?.grantRange || 'N/A'}</div>
            </div>
          </div>
        </div>
      `;
      
      if (filingsWithData.length >= 2) {
        html += `
          <div class="modal-section">
            <div class="modal-section-title">📈 Financial Trend</div>
            <div class="chart-container">
              <canvas id="financial-chart"></canvas>
            </div>
          </div>
        `;
      }
    }
    
    return html;
  },

  renderOrgGivingTab(org) {
    const grants = org.grants_data || [];
    const filings = state.selectedOrgFilings || [];
    
    // Fallback: If no structured grants list, let's use the latest filing to get the total volume
    let totalGiving = 0;
    let grantsCount = 'N/A';
    let avgGift = 0;
    let dataSource = 'Direct Digital Records';

    if (grants.length > 0) {
      totalGiving = grants.reduce((sum, g) => sum + (g.amount || 0), 0);
      grantsCount = grants.length;
      avgGift = totalGiving / grants.length;
    } else if (filings.length > 0) {
      const latest = filings[0];
      // totfuncexpns is a good proxy for giving volume in 990-PFs
      totalGiving = latest.grants_amt || latest.totfuncexpns || 0;
      dataSource = `Filing Estimate (${latest.tax_prd_yr})`;
    }

    if (totalGiving === 0 && grants.length === 0) {
      return `
        <div class="empty-state" style="padding:40px 20px;">
          <div class="icon" style="font-size:48px; margin-bottom:16px;">📊</div>
          <h3>Detailed Giving History Unavailable</h3>
          <p style="max-width:400px; margin:0 auto 24px;">This organization doesn't have digitized "Schedule I" records in the current IRS batch. This is common for organizations that file on paper or are not Private Foundations.</p>
          
          <div style="background:var(--bg-primary); padding:20px; border-radius:var(--radius-lg); border:1px solid var(--border-subtle); text-align:left; max-width:500px; margin:0 auto;">
            <p style="font-size:13px; font-weight:700; margin-bottom:8px; color:var(--text-primary);">💡 Pro Tip: Manual Lookup</p>
            <p style="font-size:12px; color:var(--text-secondary); margin-bottom:16px;">You can often find their latest gifts by searching their "Grants Paid" list directly on Google:</p>
            <button class="btn" style="width:100%; justify-content:center; background:rgb(204, 153, 61); color:white;" onclick="window.open('https://www.google.com/search?q=${encodeURIComponent(org.name + ' grant recipients Mississippi')}', '_blank')">
              🔍 Search "${org.name}" Recipients
            </button>
          </div>
          <div style="margin-top:20px;">
            <a href="https://projects.propublica.org/nonprofits/api/v2/organizations/${org.ein}/grants.json" target="_blank" style="font-size:10px; color:var(--text-tertiary); text-decoration:none;">🛠️ Diagnostic: View Raw Source API</a>
          </div>
        </div>
      `;
    }

    return `
      <div class="modal-section">
        <div class="modal-section-title">📈 Giving Insights <span style="font-size:10px; color:var(--text-tertiary); font-weight:normal; margin-left:8px;">Source: ${dataSource}</span></div>
        <div class="insights-dashboard" style="display:grid; grid-template-columns: repeat(3, 1fr); gap:16px; margin-bottom:24px;">
          <div class="insight-stat" style="background:var(--bg-primary); padding:16px; border-radius:var(--radius-lg); border:1px solid var(--border-subtle);">
            <div class="stat-label" style="font-size:11px; color:var(--text-tertiary); text-transform:uppercase;">Volume (Est.)</div>
            <div class="stat-value" style="font-size:20px; font-weight:800; color:var(--accent-blue);">${formatCurrency(totalGiving)}</div>
          </div>
          <div class="insight-stat" style="background:var(--bg-primary); padding:16px; border-radius:var(--radius-lg); border:1px solid var(--border-subtle);">
            <div class="stat-label" style="font-size:11px; color:var(--text-tertiary); text-transform:uppercase;">Grants Paid</div>
            <div class="stat-value" style="font-size:20px; font-weight:800; color:var(--accent-blue);">${grantsCount}</div>
          </div>
          <div class="insight-stat" style="background:var(--bg-primary); padding:16px; border-radius:var(--radius-lg); border:1px solid var(--border-subtle);">
            <div class="stat-label" style="font-size:11px; color:var(--text-tertiary); text-transform:uppercase;">Typical Gift</div>
            <div class="stat-value" style="font-size:20px; font-weight:800; color:var(--accent-blue);">${avgGift > 0 ? formatCurrency(avgGift) : 'Varies'}</div>
          </div>
        </div>
      </div>

      ${grants.length > 0 ? `
      <div class="modal-section">
        <div class="modal-section-title">🏢 Recent Top Recipients</div>
        <div class="recipients-list">
          ${[...grants].sort((a,b) => b.amount - a.amount).slice(0, 10).map(r => `
            <div class="recipient-row" style="display:flex; justify-content:space-between; align-items:center; padding:12px 0; border-bottom:1px solid var(--border-subtle);">
              <div class="recipient-info">
                <div class="recipient-name" style="font-weight:600; font-size:14px;">${r.grantee_name}</div>
                <div class="recipient-meta" style="font-size:11px; color:var(--text-tertiary);">
                  ${r.grantee_city || ''}, ${r.grantee_state || ''} · ${r.purpose || 'General Support'}
                </div>
              </div>
              <div class="recipient-amount" style="font-weight:700; color:var(--accent-emerald); font-size:14px;">${formatCurrency(r.amount)}</div>
            </div>
          `).join('')}
        </div>
      </div>
      ` : `
      <div class="modal-section" style="background:rgba(217, 119, 6, 0.05); padding:20px; border-radius:var(--radius-lg); border-left:4px solid var(--accent-gold);">
        <p style="font-size:13px; color:var(--text-secondary);">Recipients list is currently paper-only or missing from the API. However, based on their latest 990 filing, they are actively giving approximately <strong>${formatCurrency(totalGiving)}</strong> per year.</p>
      </div>
      `}
    `;
  },

  renderOrgFilingsTab(filingsWithData, filingsWithout) {
    let html = '<div class="modal-section"><div class="modal-section-title">📂 Filing History (990)</div><div class="filings-list">';
    
    const all = [...filingsWithData, ...filingsWithout].sort((a,b) => (b.tax_prd_yr || 0) - (a.tax_prd_yr || 0));
    
    all.forEach(f => {
      html += `
        <div class="filing-row" style="display:flex; justify-content:space-between; align-items:center; padding:12px 0; border-bottom:1px solid var(--border-subtle);">
          <div class="filing-main">
            <div class="filing-year" style="font-weight:600;">Tax Year ${f.tax_prd_yr || f.tax_prd || 'N/A'}</div>
            <div class="filing-meta" style="font-size:12px; color:var(--text-tertiary);">
              Form 990${f.formtype === 1 ? '-EZ' : f.formtype === 2 ? '-PF' : ''} · ${f.totrevenue ? `Revenue: ${formatCurrency(f.totrevenue)}` : 'Digital data N/A'}
            </div>
          </div>
          ${f.pdf_url ? `<a href="${f.pdf_url}" target="_blank" class="btn-sm" style="text-decoration:none;">📥 PDF</a>` : '<span class="btn-sm disabled" style="opacity:0.5; cursor:not-allowed;" title="PDF not available for this filing">🚫 No PDF</span>'}
        </div>
      `;
    });
    
    html += '</div></div>';
    return html;
  },

  
  /**
   * Render financial trend chart using Canvas
   */
  renderFinancialChart(filings) {
    const canvas = document.getElementById('financial-chart');
    if (!canvas) return;
    
    const ctx = canvas.getContext('2d');
    const dpr = window.devicePixelRatio || 1;
    const rect = canvas.parentElement.getBoundingClientRect();
    
    canvas.width = rect.width * dpr;
    canvas.height = 250 * dpr;
    canvas.style.width = rect.width + 'px';
    canvas.style.height = '250px';
    ctx.scale(dpr, dpr);
    
    const width = rect.width;
    const height = 250;
    const padding = { top: 30, right: 20, bottom: 40, left: 80 };
    const chartW = width - padding.left - padding.right;
    const chartH = height - padding.top - padding.bottom;
    
    // Prepare data (reverse for chronological order)
    const data = [...filings].reverse().slice(-10);
    const years = data.map(f => f.tax_prd_yr);
    const revenues = data.map(f => f.totrevenue || 0);
    const expenses = data.map(f => f.totfuncexpns || 0);
    
    const allValues = [...revenues, ...expenses];
    const maxVal = Math.max(...allValues, 1);
    const minVal = Math.min(...allValues, 0);
    const range = maxVal - minVal || 1;
    
    const scaleY = (val) => padding.top + chartH - ((val - minVal) / range) * chartH;
    const barWidth = Math.min(30, chartW / data.length / 3);
    
    // Clear
    ctx.clearRect(0, 0, width, height);
    
    // Grid lines
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.1)';
    ctx.lineWidth = 1;
    const gridLines = 5;
    for (let i = 0; i <= gridLines; i++) {
      const y = padding.top + (chartH / gridLines) * i;
      ctx.beginPath();
      ctx.moveTo(padding.left, y);
      ctx.lineTo(width - padding.right, y);
      ctx.stroke();
      
      // Label
      const val = maxVal - (range / gridLines) * i;
      ctx.fillStyle = '#64748b';
      ctx.font = '11px Inter, sans-serif';
      ctx.textAlign = 'right';
      ctx.fillText(formatCompactCurrency(val), padding.left - 8, y + 4);
    }
    
    // Bars
    data.forEach((filing, i) => {
      const x = padding.left + (chartW / data.length) * i + (chartW / data.length) / 2;
      
      // Revenue bar
      const revH = ((revenues[i] - minVal) / range) * chartH;
      const revY = padding.top + chartH - revH;
      ctx.fillStyle = 'rgba(16, 185, 129, 0.7)';
      ctx.beginPath();
      roundRect(ctx, x - barWidth - 1, revY, barWidth, revH, 3);
      ctx.fill();
      
      // Expense bar
      const expH = ((expenses[i] - minVal) / range) * chartH;
      const expY = padding.top + chartH - expH;
      ctx.fillStyle = 'rgba(239, 68, 68, 0.5)';
      ctx.beginPath();
      roundRect(ctx, x + 1, expY, barWidth, expH, 3);
      ctx.fill();
      
      // Year label
      ctx.fillStyle = '#94a3b8';
      ctx.font = '11px Inter, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(years[i], x, height - padding.bottom + 20);
    });
    
    // Legend
    ctx.fillStyle = 'rgba(16, 185, 129, 0.7)';
    ctx.fillRect(width - 180, 8, 12, 12);
    ctx.fillStyle = '#94a3b8';
    ctx.font = '11px Inter, sans-serif';
    ctx.textAlign = 'left';
    ctx.fillText('Revenue', width - 164, 18);
    
    ctx.fillStyle = 'rgba(239, 68, 68, 0.5)';
    ctx.fillRect(width - 90, 8, 12, 12);
    ctx.fillStyle = '#94a3b8';
    ctx.fillText('Expenses', width - 74, 18);
  },
  
  /**
   * Close the detail modal
   */
  closeModal() {
    const modal = document.getElementById('modal-overlay');
    modal.classList.remove('open');
    document.body.style.overflow = '';
    state.selectedOrg = null;
  },
  
  /**
   * Toggle save/bookmark organization
   */
  toggleSave(ein, name, city, type, event) {
    if (event) event.stopPropagation();
    ein = String(ein);
    
    const idx = state.savedOrgs.findIndex(s => s.ein === ein);
    if (idx >= 0) {
      state.savedOrgs.splice(idx, 1);
      showToast(`Removed "${name}" from saved`, 'success');
    } else {
      state.savedOrgs.push({ ein, name, city, type, savedAt: Date.now() });
      showToast(`Saved "${name}"`, 'success');
    }
    
    localStorage.setItem('magnolia_saved_orgs', JSON.stringify(state.savedOrgs));
    this.updateSavedCount();
    
    // Re-render relevant views
    if (state.activeSection === 'results') this.renderResults();
    if (state.activeSection === 'saved') this.renderSavedOrgs();
    this.renderFeaturedFoundations();
    
    // Update modal save button if open
    const modalBtn = document.getElementById('modal-save-btn');
    if (modalBtn) {
      const isSaved = state.savedOrgs.some(s => s.ein === ein);
      modalBtn.className = `btn-sm ${isSaved ? 'saved' : ''}`;
      modalBtn.innerHTML = isSaved ? '★ Saved' : '☆ Save';
    }
  },
  
  /**
   * Update the saved count badge
   */
  updateSavedCount() {
    const badge = document.getElementById('saved-count');
    badge.textContent = state.savedOrgs.length;
    badge.style.display = state.savedOrgs.length > 0 ? 'inline' : 'none';
  },
  
  /**
   * Render saved organizations view
   */
  renderSavedOrgs() {
    const container = document.getElementById('saved-grid');
    const empty = document.getElementById('saved-empty');
    
    if (state.savedOrgs.length === 0) {
      container.classList.add('hidden');
      empty.classList.remove('hidden');
      return;
    }
    
    empty.classList.add('hidden');
    container.classList.remove('hidden');
    container.innerHTML = '';
    
    state.savedOrgs.forEach(org => {
      const card = document.createElement('div');
      card.className = 'result-card';
      card.innerHTML = `
        <div class="result-card-header">
          <div class="result-card-name">${org.name}</div>
        </div>
        <div class="result-card-location">📍 ${org.city || 'Mississippi'}</div>
        <div style="margin-top: 8px; display: flex; gap: 8px;">
          <button class="btn-sm primary" onclick="ui.viewOrgDetail('${org.ein}')">View 990 Data</button>
          <button class="btn-sm" style="color: var(--accent-red); border-color: var(--accent-red);" onclick="ui.toggleSave('${org.ein}', '${org.name.replace(/'/g, "\\'")}', '${(org.city || '').replace(/'/g, "\\'")}', '', event); event.stopPropagation();">
            ✕ Remove
          </button>
        </div>
      `;
      
      card.addEventListener('click', (e) => {
        if (e.target.closest('button')) return;
        this.viewOrgDetail(org.ein);
      });
      
      container.appendChild(card);
    });
  },
  
  /**
   * Update view toggle buttons
   */
  updateViewToggle() {
    document.getElementById('view-table').classList.toggle('active', state.viewMode === 'table');
    document.getElementById('view-cards').classList.toggle('active', state.viewMode === 'cards');
  },
  
  /**
   * Animate stats counter on load
   */
  animateStats() {
    const counters = document.querySelectorAll('.stat-value[data-target]');
    counters.forEach(counter => {
      const target = parseInt(counter.dataset.target);
      const increment = target / 50;
      let current = 0;
      
      const timer = setInterval(() => {
        current += increment;
        if (current >= target) {
          current = target;
          clearInterval(timer);
        }
        counter.textContent = Math.floor(current).toLocaleString() + (counter.dataset.suffix || '');
      }, 30);
    });
  },

  /**
   * Update grants count badge
   */
  updateGrantsCount() {
    const badge = document.getElementById('grants-count');
    if (typeof GRANT_OPPORTUNITIES !== 'undefined') {
      badge.textContent = GRANT_OPPORTUNITIES.length;
    }
  },

  /**
   * Render grant preview on home page (first 6)
   */
  renderGrantPreview() {
    const grid = document.getElementById('grants-preview-grid');
    if (!grid || typeof GRANT_OPPORTUNITIES === 'undefined') return;
    grid.innerHTML = '';

    let grants = [...GRANT_OPPORTUNITIES].filter(g => g.status !== 'closed');

    // Apply county filter if active (multi-select)
    if (state.selectedCounties.length > 0) {
      grants = grants.filter(g => {
        const counties = resolveCounties(g.geoFocus);
        return state.selectedCounties.some(sc => counties.includes(sc));
      });
    }

    const preview = grants.slice(0, 6);
    preview.forEach(grant => {
      grid.appendChild(this.renderGrantCard(grant));
    });

    if (preview.length === 0) {
      const countyText = state.selectedCounties.length <= 3
        ? state.selectedCounties.join(', ')
        : `${state.selectedCounties.length} selected counties`;
      grid.innerHTML = `
        <div class="empty-state" style="grid-column: 1 / -1;">
          <div class="icon">📍</div>
          <h3>No grants found for ${countyText}</h3>
          <p>Try selecting different counties to find eligible grants.</p>
        </div>
      `;
    }
  },

  /**
   * Render full grant opportunities page
   */
  async renderGrantOpportunities(filter = null) {
    const grid = document.getElementById('grants-grid');
    if (!grid || typeof GRANT_OPPORTUNITIES === 'undefined') return;
    grid.innerHTML = '';

    const activeFilter = filter || state.grantFilter || 'all';
    
    // Live Federal Grants Special Case
    if (activeFilter === 'federal') {
      grid.innerHTML = '<div class="loading-spinner">📡 Connecting to Grants.gov Live Feed...</div>';
      try {
        const fedData = await api.searchFederalGrants();
        grid.innerHTML = '';
        if (fedData.organizations.length === 0) {
          throw new Error('No federal grants found');
        }
        fedData.organizations.forEach(g => grid.appendChild(this.renderGrantCard(g)));
        return;
      } catch (err) {
        grid.innerHTML = `
          <div class="empty-state" style="grid-column: 1 / -1;">
            <div class="icon">📡</div>
            <h3>Federal Feed Connection Issue</h3>
            <p>Our secure connection to Grants.gov is currently being proxied. This can sometimes take a moment or require a secondary attempt.</p>
            <button class="btn-sm primary" onclick="ui.renderGrantOpportunities('federal')" style="margin-top: 15px;">🔄 Retry Connection</button>
            <button class="btn-sm" onclick="ui.filterGrants('all')" style="margin-top: 15px; margin-left: 8px;">📚 Show Static Grants Only</button>
          </div>
        `;
        return;
      }
    }

    // Merge GRANT_OPPORTUNITIES with curated foundation grant-makers
    let allGrants = [...GRANT_OPPORTUNITIES];
    
    // Add MS_FOUNDATIONS that look like grant opportunities (have grantRange or mission)
    if (typeof MS_FOUNDATIONS !== 'undefined') {
      MS_FOUNDATIONS.forEach(f => {
        if (!allGrants.some(g => g.ein === f.ein || (g.name === f.name && g.funder === f.name))) {
          allGrants.push({
            id: `found-${f.ein || f.name.replace(/\s+/g, '-').toLowerCase()}`,
            name: f.name + ' Annual Giving',
            ein: f.ein,
            funder: f.name,
            amount: f.grantRange || 'Varies',
            deadline: 'Check website',
            description: f.mission || 'General support for Mississippi nonprofits.',
            eligibility: ['501(c)(3) nonprofits'],
            focusAreas: f.focusAreas || [],
            geoFocus: f.geoFocus || 'Statewide',
            applyUrl: f.applyUrl || f.website,
            category: (f.type && typeof f.type === 'string' && f.type.toLowerCase().includes('corporate')) ? 'corporate' : 'foundation',
            status: 'open'
          });
        }
      });
    }

    let grants = activeFilter === 'all'
      ? allGrants
      : allGrants.filter(g => g.category === activeFilter);

    // Filter by county early for the initial render
    let displayGrants = [...grants];
    if (state.grantsCounties.length > 0) {
      displayGrants = displayGrants.filter(g => {
        const counties = resolveCounties(g.geoFocus);
        return state.grantsCounties.some(sc => counties.includes(sc));
      });
    }

    // Phase 1: Render curated/static results immediately so the user isn't stuck with a blank screen
    displayGrants.forEach(grant => {
      grid.appendChild(this.renderGrantCard(grant));
    });

    // Phase 2: Background Discovery - Pull live 990-PFs if in Foundation tab or "All"
    if (activeFilter === 'all' || activeFilter === 'foundation') {
      try {
        const discovered = await api.discoverFoundations();
        if (discovered.organizations) {
          discovered.organizations.forEach(org => {
            // Check for duplicates
            if (!grants.some(g => g.ein === org.ein)) {
              const discItem = {
                id: `disc-${org.ein}`,
                name: org.name,
                ein: org.ein,
                funder: org.name,
                amount: 'Check 990-PF',
                deadline: 'Varies',
                description: `Live discovered foundation from IRS 990-PF records. Serving Mississippi nonprofits.`,
                eligibility: ['501(c)(3) nonprofits'],
                focusAreas: [getNTEELabel(org.ntee_code)],
                geoFocus: `${org.city || 'MS'}, MS`,
                applyUrl: `https://projects.propublica.org/nonprofits/organizations/${org.ein}`,
                category: 'foundation',
                status: 'open',
                isDiscovered: true
              };

              // Apply county filter to discovered item if needed
              let shouldAdd = true;
              if (state.grantsCounties.length > 0) {
                const counties = resolveCounties(discItem.geoFocus);
                shouldAdd = state.grantsCounties.some(sc => counties.includes(sc));
              }

              if (shouldAdd) {
                grid.appendChild(this.renderGrantCard(discItem));
              }
            }
          });
        }
      } catch (e) {
        console.warn('Foundation discovery failed, using curated list only.');
      }
    }

    if (grid.children.length === 0) {
      const countyText = state.grantsCounties.length > 0
        ? (state.grantsCounties.length <= 3 ? state.grantsCounties.join(', ') : `${state.grantsCounties.length} selected counties`)
        : 'this category';
      grid.innerHTML = `
        <div class="empty-state" style="grid-column: 1 / -1;">
          <div class="icon">📍</div>
          <h3>No grants found for ${countyText}</h3>
          <p>Try selecting different counties or category.</p>
        </div>
      `;
    }
  },

  /**
   * Filter grants by county — no longer used (handled by multi-select picker)
   */
  filterGrantsByCounty(county) {
    // Legacy — handled by multi-select picker now
  },

  /**
   * Filter grant opportunities by category
   */
  filterGrants(category) {
    state.grantFilter = category;

    // Update tab styles
    document.querySelectorAll('[data-grant-filter]').forEach(tab => {
      if (tab.dataset.grantFilter === category) {
        tab.style.outline = '2px solid var(--accent-emerald)';
        tab.style.outlineOffset = '1px';
      } else {
        tab.style.outline = 'none';
      }
    });

    this.renderGrantOpportunities(category);
  },

  setGrantView(view) {
    state.grantViewMode = view;
    document.getElementById('grant-view-list').classList.toggle('active', view === 'list');
    document.getElementById('grant-view-calendar').classList.toggle('active', view === 'calendar');
    
    document.getElementById('grants-grid-container').classList.toggle('hidden', view !== 'list');
    document.getElementById('grants-calendar-container').classList.toggle('hidden', view !== 'calendar');
    
    if (view === 'calendar') {
      this.renderCalendar();
    } else {
      this.renderGrantOpportunities();
    }
  },

  prevMonth() {
    state.calendarDate.setMonth(state.calendarDate.getMonth() - 1);
    this.renderCalendar();
  },

  nextMonth() {
    state.calendarDate.setMonth(state.calendarDate.getMonth() + 1);
    this.renderCalendar();
  },

  renderCalendar() {
    const grid = document.getElementById('calendar-grid');
    const header = document.getElementById('calendar-month-year');
    if (!grid || !header) return;

    // Keep the week headers
    grid.innerHTML = `
      <div class="day-name">Sun</div><div class="day-name">Mon</div><div class="day-name">Tue</div>
      <div class="day-name">Wed</div><div class="day-name">Thu</div><div class="day-name">Fri</div>
      <div class="day-name">Sat</div>
    `;

    const viewDate = state.calendarDate;
    const year = viewDate.getFullYear();
    const month = viewDate.getMonth();

    const monthNames = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
    header.textContent = `${monthNames[month]} ${year}`;

    const firstDay = new Date(year, month, 1).getDay();
    const daysInMonth = new Date(year, month + 1, 0).getDate();
    const prevMonthDays = new Date(year, month, 0).getDate();

    // Get all grants for this month
    const grantsArray = typeof GRANT_OPPORTUNITIES !== 'undefined' ? [...GRANT_OPPORTUNITIES] : [];
    const monthGrants = grantsArray.filter(g => {
      const dDate = parseDate(g.deadline);
      return dDate && dDate.getMonth() === month && dDate.getFullYear() === year;
    });

    // Previous month overlap
    for (let i = firstDay - 1; i >= 0; i--) {
      const day = document.createElement('div');
      day.className = 'calendar-day other-month';
      day.innerHTML = `<span class="day-number">${prevMonthDays - i}</span>`;
      grid.appendChild(day);
    }

    // Actual days
    for (let i = 1; i <= daysInMonth; i++) {
      const day = document.createElement('div');
      const isToday = i === new Date().getDate() && month === new Date().getMonth() && year === new Date().getFullYear();
      day.className = `calendar-day ${isToday ? 'today' : ''}`;
      day.innerHTML = `<span class="day-number">${i}</span><div class="calendar-events"></div>`;
      
      const eventsContainer = day.querySelector('.calendar-events');
      
      // Find grants for this specific day
      const dayGrants = monthGrants.filter(g => {
        const dDate = parseDate(g.deadline);
        return dDate && dDate.getDate() === i;
      });

      dayGrants.forEach(g => {
        const event = document.createElement('div');
        let catClass = 'event-private';
        if (g.category === 'government') catClass = 'event-corp'; // Use gold (event-corp is gold)
        if (g.category === 'corporate') catClass = 'event-corp';
        
        event.className = `calendar-event ${catClass}`;
        event.textContent = g.name;
        event.title = `${g.funder}: ${g.name}`;
        event.onclick = (e) => {
          e.stopPropagation();
          const target = document.getElementById(`grant-card-${g.id}`);
          if (target) {
             this.setGrantView('list');
             target.scrollIntoView({ behavior: 'smooth', block: 'center' });
             target.classList.add('pulse-highlight');
             setTimeout(() => target.classList.remove('pulse-highlight'), 2000);
          } else {
             // If not in current list (maybe hidden by live federal toggle), just show all info
             showToast(g.name, 'info');
          }
        };
        eventsContainer.appendChild(event);
      });

      grid.appendChild(day);
    }
  },

  /**
   * Render a single grant opportunity card
   */
  renderGrantCard(grant) {
    const card = document.createElement('div');
    card.className = 'featured-card';
    card.id = `grant-card-${grant.id}`;

    const catColors = {
      corporate: { bg: 'rgba(245,158,11,0.12)', border: 'rgba(245,158,11,0.3)', text: '#f59e0b', label: 'Corporate' },
      foundation: { bg: 'rgba(139,92,246,0.12)', border: 'rgba(139,92,246,0.3)', text: '#8b5cf6', label: 'Foundation' },
      government: { bg: 'rgba(204,153,61,0.12)', border: 'rgba(204,153,61,0.3)', text: 'rgb(204,153,61)', label: 'Government' },
      religious: { bg: 'rgba(168,85,247,0.12)', border: 'rgba(168,85,247,0.3)', text: '#a855f7', label: 'Faith-Based' }
    };
    const cat = catColors[grant.category] || catColors.foundation;

    // Resolve eligible counties
    const eligibleCounties = resolveCounties(grant.geoFocus);
    const isStatewide = eligibleCounties.length >= 80;
    const countyLabel = isStatewide 
      ? 'All 82 counties (Statewide)'
      : `${eligibleCounties.length} eligible ${eligibleCounties.length === 1 ? 'county' : 'counties'}`;
    
    // Highlight matching counties if filter active
    const activeCounties = [...state.selectedCounties, ...state.grantsCounties];
    const matchedCounties = activeCounties.filter(c => eligibleCounties.includes(c));

    const cardId = `counties-${grant.id}`;

    const isShadow = grant.isShadow || false;
    const isTracked = !!state.workspace.tracked[grant.id];
    const hasNotes = !!state.workspace.notes[grant.id];

    let matchBadgeHTML = '';
    let matchQuality = { label: 'Analyzing...', color: '#6b7280', icon: '🤖' };

    if (grant.matchScore !== undefined) {
      matchQuality = this.getMatchQuality(grant.matchScore);
      const reasonsHTML = (grant.matchReasons || []).map(r => `<div class="match-reason-item"><span>${r}</span></div>`).join('');
      
      matchBadgeHTML = `
        <div class="smart-match-container">
          <div class="smart-match-header">
            <div class="smart-match-label">${matchQuality.icon} ${matchQuality.label}</div>
            <div class="smart-match-score">${Math.round(grant.matchScore)}% Match</div>
          </div>
          <div class="match-progress-bg">
            <div class="match-progress-fill" style="width: ${grant.matchScore}%; background: ${matchQuality.color};"></div>
          </div>
          ${reasonsHTML ? `<div class="match-reasons-list">${reasonsHTML}</div>` : ''}
        </div>
      `;
    }

    card.innerHTML = `
      ${isShadow ? `
        <div class="shadow-registry-badge">
          <i>🕵️</i> Shadow Registry Record
        </div>
      ` : ''}
      <div class="featured-card-header">
        <div class="featured-card-name">${grant.name}</div>
        <span class="featured-card-type" style="background:${cat.bg}; color:${cat.text}; border: 1px solid ${cat.border};">${cat.label}</span>
      </div>
      ${matchBadgeHTML}
      <div style="font-size: 13px; color: var(--text-tertiary); margin-bottom: 8px; font-weight: 500;">
        Funder: ${grant.funder}
      </div>
      <div class="featured-card-mission">${grant.description}</div>
      <div class="featured-card-meta">
        <span class="meta-tag money">Amount: ${grant.amount}</span>
        <span class="meta-tag" style="color: var(--accent-red);">Deadline: ${grant.deadline}</span>
        <span class="meta-tag location">Region: ${grant.geoFocus}</span>
      </div>
      <div style="margin-top: 12px;">
        <div style="font-size: 11px; color: var(--text-tertiary); margin-bottom: 6px; text-transform: uppercase; letter-spacing: 0.5px; font-weight: 600;">Eligibility</div>
        <div class="focus-tags">
          ${(grant.eligibility || []).map(e => `<span class="focus-tag">${e}</span>`).join('')}
          ${(!grant.eligibility || grant.eligibility.length === 0) ? '<span class="focus-tag">See details</span>' : ''}
        </div>
      </div>
      <div style="margin-top: 8px;">
        <div style="font-size: 11px; color: var(--text-tertiary); margin-bottom: 6px; text-transform: uppercase; letter-spacing: 0.5px; font-weight: 600;">Focus Areas</div>
        <div class="focus-tags">
          ${(grant.focusAreas || []).map(a => `<span class="focus-tag" style="background: var(--accent-emerald-dim); border-color: rgba(16,185,129,0.3); color: var(--accent-emerald);">${a}</span>`).join('')}
          ${(!grant.focusAreas || grant.focusAreas.length === 0) ? '<span class="focus-tag">General Support</span>' : ''}
        </div>
      </div>
      <div class="featured-card-actions">
        ${grant.applyUrl ? `<a href="${grant.applyUrl}" target="_blank" class="btn-sm primary">Apply / Learn More</a>` : ''}
        <button class="btn-icon ${isTracked ? 'active' : ''}" title="${isTracked ? 'Stop Tracking' : 'Add to Workspace Pipeline'}" onclick="ui.toggleTrackGrant('${grant.id}', '${grant.name.replace(/'/g, "\\'")}', '${grant.funder}', event)">
          📈
        </button>
        <button class="btn-icon ${hasNotes ? 'active' : ''}" title="Manage Internal Intelligence" onclick="ui.openNotesModal('${grant.id}', '${grant.name.replace(/'/g, "\\'")}')">
          📝
        </button>
      </div>
    `;

    return card;
  },

  // ── Profile & Smart Matching ─────────────────────────────────────────────

  openProfileModal() {
    const modal = document.getElementById('profile-modal');
    // Load from state to UI
    const checkboxes = document.querySelectorAll('#profile-causes input[type="checkbox"]');
    checkboxes.forEach(cb => {
      cb.checked = state.userProfile.causes.includes(cb.value);
    });
    this.updateCountyPicker('profile');
    
    modal.style.display = 'flex';
    requestAnimationFrame(() => {
      modal.classList.add('open');
    });
  },

  closeProfileModal() {
    const modal = document.getElementById('profile-modal');
    modal.classList.remove('open');
    setTimeout(() => {
      modal.style.display = 'none';
    }, 300);
  },

  saveProfile() {
    // Read from UI to state
    const causes = Array.from(document.querySelectorAll('#profile-causes input[type="checkbox"]:checked')).map(cb => cb.value);
    state.userProfile.causes = causes;
    // counties are already in state.userProfile.counties via toggleCounty

    // Save to local storage
    localStorage.setItem('magnolia_profile', JSON.stringify(state.userProfile));

    this.closeProfileModal();
    showToast('Profile saved! Matching engine updated.');
    
    // Refresh the home page feed if we are on it
    if (state.activeSection === 'home') {
      this.showSection('home');
    }
  },

  calculateMatchScore(item) {
    let score = 0;
    let reasons = [];
    
    const profile = state.userProfile;
    if (profile.causes.length === 0 && profile.counties.length === 0) {
      return { score: 0, reasons: [] };
    }

    // 1. Geography Matching (Critical Weight: 40%)
    const itemCounties = resolveCounties(item.geoFocus);
    const isStatewide = itemCounties.length >= 80 || (item.geoFocus && item.geoFocus.toLowerCase().includes('statewide'));
    
    if (profile.counties.length > 0) {
      const intersection = profile.counties.filter(c => itemCounties.includes(c));
      
      if (intersection.length > 0) {
        if (!isStatewide) {
          score += 40; // Hyper-local match
          reasons.push('📍 Precision focus on your area');
        } else {
          score += 25; // Good coverage
          reasons.push('📍 Supports your region (Statewide)');
        }
      }
    } else {
      score += 15;
    }

    // 2. Cause Alignment (Maximum Weight: 45%)
    if (profile.causes.length > 0 && item.focusAreas && item.focusAreas.length > 0) {
      const overlap = profile.causes.filter(cause => {
        return item.focusAreas.some(fa => fa && cause && fa.toLowerCase().includes(cause.toLowerCase()) || (cause && cause.toLowerCase().includes((fa || '').toLowerCase())));
      });

      if (overlap.length > 0) {
        score += 45;
        reasons.push(`🎯 Strategic alignment with ${overlap[0]}`);
      } else if (item.focusAreas.some(fa => fa && (fa.toLowerCase().includes('community') || fa.toLowerCase().includes('emergency')))) {
        score += 20; 
        reasons.push('🎯 Flexible community support');
      }
    } else {
      score += 15;
    }

    // 3. Institution Grade Indicators (+15%)
    if (item.isShadow) {
      score += 10;
      reasons.push('💎 Shadow Registry (Unique Data)');
    }
    
    if (item.featured) {
      score += 5;
    }

    return { score: Math.min(99, score), reasons: reasons };
  },

  async renderForYouFeed() {
    const grid = document.getElementById('foryou-grid');
    const section = document.getElementById('foryou-section');
    if (!grid || !section) return;

    if (state.userProfile.causes.length === 0 && state.userProfile.counties.length === 0) {
      section.style.display = 'none';
      return;
    }

    section.style.display = 'block';
    grid.innerHTML = '<div class="loading-spinner">✨ Matching you with Curated, IRS, and Federal opportunities...</div>';

    // Gather all items to score (Foundations + Grants + Live Discoveries + Federal)
    let allOpportunities = [];
    if (typeof MS_FOUNDATIONS !== 'undefined') {
      allOpportunities = allOpportunities.concat(MS_FOUNDATIONS.map(f => ({ ...f, _type: 'foundation' })));
    }
    if (typeof GRANT_OPPORTUNITIES !== 'undefined') {
      allOpportunities = allOpportunities.concat(GRANT_OPPORTUNITIES.map(g => ({ ...g, _type: 'grant' })));
    }

    try {
      // Integration: Smart pull from Grants.gov for the feed
      const fed = await api.searchFederalGrants();
      if (fed.organizations) {
        allOpportunities = allOpportunities.concat(fed.organizations.map(o => ({ ...o, _type: 'grant', isFederal: true })));
      }
      
      // Integration: Discover new foundations for the feed
      const disc = await api.discoverFoundations();
      if (disc.organizations) {
        allOpportunities = allOpportunities.concat(disc.organizations.map(org => ({
          ...org,
          funder: org.name,
          geoFocus: `${org.city}, MS`,
          _type: 'foundation',
          isDiscovered: true
        })));
      }
    } catch (e) {
      console.warn('Smart matching supplement failed, using primary database only.');
    }

    grid.innerHTML = '';

    // Score them
    const scored = allOpportunities.map(item => {
      const match = this.calculateMatchScore(item);
      return { item, score: match.score, reasons: match.reasons };
    });

    // Filter to top matches (e.g. >= 50%) and sort descending
    const topMatches = scored.filter(s => s.score >= 50).sort((a, b) => b.score - a.score);

    if (topMatches.length === 0) {
      grid.innerHTML = `
        <div class="empty-state" style="grid-column: 1 / -1;">
          <div class="icon">🔍</div>
          <h3>No strong matches found</h3>
          <p>Try expanding your operating counties or selecting more causes.</p>
        </div>
      `;
      return;
    }

    // Render top 6 matches
    topMatches.slice(0, 6).forEach(matchObj => {
      let cardEl;
      if (matchObj.item._type === 'foundation') {
        const foundationCopy = { ...matchObj.item, matchScore: matchObj.score, matchReasons: matchObj.reasons };
        cardEl = this.renderFoundationCard(foundationCopy);
      } else {
        const grantCopy = { ...matchObj.item, matchScore: matchObj.score, matchReasons: matchObj.reasons };
        cardEl = this.renderGrantCard(grantCopy);
      }
      grid.appendChild(cardEl);
    });
  },

  /**
   * Populate the Deadline Countdown ticker with upcoming opportunities
   */
  renderDeadlineCountdown() {
    const list = document.getElementById('deadline-list');
    const ticker = document.getElementById('deadline-ticker');
    const countLabel = document.getElementById('ticker-count-label');
    const countStat = document.getElementById('countdown-count');
    
    if (!list || typeof GRANT_OPPORTUNITIES === 'undefined') return;

    const now = new Date();
    const fortyFiveDaysLater = new Date();
    fortyFiveDaysLater.setDate(now.getDate() + 45);

    // Filter grants with deadlines in the next 45 days
    const upcoming = GRANT_OPPORTUNITIES.filter(g => {
      if (!g.deadline || g.deadline === 'Multiple') return false;
      const dDate = parseDate(g.deadline);
      return dDate && dDate >= now && dDate <= fortyFiveDaysLater;
    }).sort((a, b) => parseDate(a.deadline) - parseDate(b.deadline));

    if (upcoming.length === 0) {
      ticker.classList.add('hidden');
      if (countStat) countStat.setAttribute('data-target', '0');
      return;
    }

    ticker.classList.remove('hidden');
    list.innerHTML = '';
    countLabel.textContent = `${upcoming.length} Found`;
    if (countStat) countStat.setAttribute('data-target', upcoming.length);

    upcoming.forEach(g => {
      const dDate = parseDate(g.deadline);
      const diffTime = Math.abs(dDate - now);
      const diffDays = Math.ceil(diffTime / (1000 * 60 * 60 * 24));
      
      const item = document.createElement('div');
      item.className = 'deadline-item';
      item.innerHTML = `
        <div class="program-funder">${g.funder}</div>
        <div class="program-name">${g.name}</div>
        <div class="program-meta">
          <span class="date-label">Due: ${g.deadline}</span>
          <span class="days-left">${diffDays} Days Left</span>
        </div>
      `;
      item.onclick = () => {
        this.showSection('grants');
        this.filterGrants(g.category);
        
        // Slight delay to allow DOM render before scrolling
        setTimeout(() => {
          const target = document.getElementById(`grant-card-${g.id}`);
          if (target) {
            target.scrollIntoView({ behavior: 'smooth', block: 'center' });
            target.style.outline = '2px solid var(--accent-gold)';
            target.style.boxShadow = '0 0 20px rgba(217, 119, 6, 0.4)';
            setTimeout(() => {
              target.style.outline = 'none';
              target.style.boxShadow = 'var(--shadow-lg)';
            }, 2000);
          }
        }, 300);
      };
      list.appendChild(item);
    });
  },

  getMatchQuality(score) {
    if (score >= 85) return { label: 'High Probability', color: '#059669', icon: '🚀' };
    if (score >= 65) return { label: 'Strong Match', color: '#3b82f6', icon: '✨' };
    if (score >= 40) return { label: 'Moderate Fit', color: '#f59e0b', icon: '⚖️' };
    return { label: 'Exploring Alignment', color: '#6b7280', icon: '🔍' };
  },

  // ── Workspace & Tracking ─────────────────────────────────────────────

  saveWorkspace() {
    localStorage.setItem('magnolia_workspace', JSON.stringify(state.workspace));
    this.updateWorkspaceStats();
  },

  toggleTrackGrant(grantId, name, funder, event) {
    if (event) event.stopPropagation();
    
    if (state.workspace.tracked[grantId]) {
      delete state.workspace.tracked[grantId];
      showToast('Removed from Workspace');
    } else {
      state.workspace.tracked[grantId] = {
        name,
        funder,
        status: 'draft',
        trackedAt: new Date().toISOString()
      };
      showToast('Added to Grant Pipeline!');
    }
    this.saveWorkspace();
    
    // UI Feedback
    if (state.activeSection === 'workspace') this.renderWorkspace();
    else if (state.activeSection === 'grants') this.renderGrantOpportunities();
    else if (state.activeSection === 'home') this.showSection('home');
  },

  changeGrantStatus(grantId, status) {
    if (state.workspace.tracked[grantId]) {
      state.workspace.tracked[grantId].status = status;
      this.saveWorkspace();
      this.renderWorkspace();
      showToast(`Updated to ${status.charAt(0).toUpperCase() + status.slice(1)}`);
    }
  },

  openNotesModal(grantId, name) {
    state.selectedNoteId = grantId;
    const modal = document.getElementById('notes-modal');
    const textarea = document.getElementById('notes-textarea');
    const nameEl = document.getElementById('notes-grant-name');
    
    nameEl.textContent = `Intelligence: ${name}`;
    textarea.value = state.workspace.notes[grantId] || '';
    
    modal.style.display = 'flex';
    requestAnimationFrame(() => modal.classList.add('open'));
  },

  closeNotesModal() {
    const modal = document.getElementById('notes-modal');
    modal.classList.remove('open');
    setTimeout(() => { modal.style.display = 'none'; }, 300);
  },

  saveNotes() {
    const text = document.getElementById('notes-textarea').value;
    if (state.selectedNoteId) {
      if (text.trim()) {
        state.workspace.notes[state.selectedNoteId] = text;
      } else {
        delete state.workspace.notes[state.selectedNoteId];
      }
      this.saveWorkspace();
      this.closeNotesModal();
      showToast('Intelligence saved successfully.');
      
      // Refresh current view to update icons
      if (state.activeSection === 'workspace') this.renderWorkspace();
      else if (state.activeSection === 'grants') this.renderGrantOpportunities();
    }
  },

  updateWorkspaceStats() {
    const trackedCount = Object.keys(state.workspace.tracked).length;
    const pendingCount = Object.values(state.workspace.tracked).filter(g => g.status === 'submitted' || g.status === 'pending').length;
    const awardedCount = Object.values(state.workspace.tracked).filter(g => g.status === 'awarded').length;
    
    const countBadge = document.getElementById('workspace-count');
    if (countBadge) countBadge.textContent = trackedCount > 0 ? trackedCount : 'PRO';
    
    const wsTotal = document.getElementById('ws-stat-total');
    const wsPending = document.getElementById('ws-stat-pending');
    const wsAwarded = document.getElementById('ws-stat-awarded');
    
    if (wsTotal) wsTotal.textContent = trackedCount;
    if (wsPending) wsPending.textContent = pendingCount;
    if (wsAwarded) wsAwarded.textContent = awardedCount;
  },

  renderWorkspace() {
    this.updateWorkspaceStats();
    
    const columns = {
      draft: document.getElementById('pipeline-draft'),
      submitted: document.getElementById('pipeline-submitted'),
      pending: document.getElementById('pipeline-pending'),
      awarded: document.getElementById('pipeline-awarded')
    };

    const countEls = {
      draft: document.getElementById('count-draft'),
      submitted: document.getElementById('count-submitted'),
      pending: document.getElementById('count-pending'),
      awarded: document.getElementById('count-awarded')
    };

    // Check if elements exist
    if (!columns.draft) return;

    // Reset columns
    Object.values(columns).forEach(col => col.innerHTML = '');
    const counts = { draft: 0, submitted: 0, pending: 0, awarded: 0 };

    // Group tracked grants
    Object.entries(state.workspace.tracked).forEach(([id, data]) => {
      const col = columns[data.status] || columns.draft;
      counts[data.status]++;
      
      const card = document.createElement('div');
      card.className = 'pipeline-card';
      const hasNotes = !!state.workspace.notes[id];
      
      card.innerHTML = `
        <div class="pipeline-card-funder">${data.funder}</div>
        <div class="pipeline-card-name">${data.name}</div>
        <div class="pipeline-card-footer">
          <div style="display:flex; gap:6px;">
            <span onclick="ui.openNotesModal('${id}', '${data.name.replace(/'/g, "\\'")}')" style="cursor:pointer; ${hasNotes ? 'color:var(--accent-gold);' : ''}">📝 ${hasNotes ? 'Notes+' : 'Add Note'}</span>
            <span onclick="ui.toggleTrackGrant('${id}', '', '', event)" style="cursor:pointer; color:var(--accent-red);">❌</span>
          </div>
          <select class="pipeline-status-select" onchange="ui.changeGrantStatus('${id}', this.value)">
            <option value="draft" ${data.status === 'draft' ? 'selected' : ''}>Research</option>
            <option value="submitted" ${data.status === 'submitted' ? 'selected' : ''}>Submitted</option>
            <option value="pending" ${data.status === 'pending' ? 'selected' : ''}>Pending</option>
            <option value="awarded" ${data.status === 'awarded' ? 'selected' : ''}>Awarded</option>
          </select>
        </div>
      `;
      col.appendChild(card);
    });

    // Update counts
    Object.entries(counts).forEach(([status, count]) => {
      if (countEls[status]) countEls[status].textContent = count;
    });
  }

};

function parseDate(dateStr) {
  if (!dateStr) return null;
  const now = new Date();
  const currentYear = now.getFullYear();

  // Handle common formats like "MM/DD/YYYY" or "YYYY-MM-DD"
  if (dateStr.includes('/') || (dateStr.includes('-') && dateStr.split('-')[0].length === 4)) {
    const parts = dateStr.includes('/') ? dateStr.split('/') : dateStr.split('-');
    if (parts.length >= 3) {
      if (dateStr.includes('/')) return new Date(parts[2], parts[0] - 1, parts[1]);
      return new Date(parts[0], parts[1] - 1, parts[2]);
    }
  }

  // Handle formats like "March 1" or "June 1st"
  const months = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
  const monthAbbr = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
  
  const normalized = dateStr.toLowerCase();
  let monthIndex = -1;
  
  months.forEach((m, i) => { if (normalized.includes(m)) monthIndex = i; });
  if (monthIndex === -1) {
    monthAbbr.forEach((m, i) => { if (normalized.includes(m)) monthIndex = i; });
  }

  if (monthIndex !== -1) {
    const dayMatch = normalized.match(/\d+/);
    const day = dayMatch ? parseInt(dayMatch[0]) : 1;
    
    let year = currentYear;
    let d = new Date(year, monthIndex, day);
    
    // If the date is in the past, assume it's for next year
    if (d < now && !normalized.includes(String(year))) {
      d = new Date(year + 1, monthIndex, day);
    }
    return d;
  }
  
  return null;
}


// ═══════════════════════════════════════════════════════════════════════════
// Utility Functions
// ═══════════════════════════════════════════════════════════════════════════

function formatEIN(ein) {
  if (!ein) return 'N/A';
  ein = String(ein);
  if (ein.includes('-')) return ein;
  if (ein.length >= 9) return `${ein.slice(0, 2)}-${ein.slice(2)}`;
  return ein;
}

function formatCurrency(val) {
  if (val == null || isNaN(val)) return 'N/A';
  val = Number(val);
  if (Math.abs(val) >= 1e9) return `$${(val / 1e9).toFixed(1)}B`;
  if (Math.abs(val) >= 1e6) return `$${(val / 1e6).toFixed(1)}M`;
  if (Math.abs(val) >= 1e3) return `$${(val / 1e3).toFixed(0)}K`;
  return `$${val.toLocaleString()}`;
}

function formatCompactCurrency(val) {
  if (val == null || isNaN(val)) return '';
  val = Number(val);
  if (Math.abs(val) >= 1e9) return `$${(val / 1e9).toFixed(1)}B`;
  if (Math.abs(val) >= 1e6) return `$${(val / 1e6).toFixed(1)}M`;
  if (Math.abs(val) >= 1e3) return `$${(val / 1e3).toFixed(0)}K`;
  return `$${val.toFixed(0)}`;
}

function getFormTypeLabel(subseccd) {
  const code = Number(subseccd);
  if (code === 3) return { label: '501(c)(3)', class: 'pc' };
  if (code === 92) return { label: '990-PF', class: 'pf' };
  if (code >= 2 && code <= 28) return { label: `501(c)(${code})`, class: 'other' };
  return { label: subseccd ? `Code ${subseccd}` : 'Unknown', class: 'other' };
}

function getNTEELabel(code) {
  if (!code) return 'N/A';
  const letter = code.charAt(0).toUpperCase();
  const labelMap = {
    'A': 'Arts & Culture',
    'B': 'Education',
    'C': 'Environment',
    'D': 'Animal-Related',
    'E': 'Health Care',
    'F': 'Mental Health',
    'G': 'Disease/Medical',
    'H': 'Medical Research',
    'I': 'Crime & Legal',
    'J': 'Employment',
    'K': 'Food & Nutrition',
    'L': 'Housing',
    'M': 'Public Safety',
    'N': 'Recreation',
    'O': 'Youth Development',
    'P': 'Human Services',
    'Q': 'International',
    'R': 'Civil Rights',
    'S': 'Community Improvement',
    'T': 'Philanthropy',
    'U': 'Science & Tech',
    'V': 'Social Science',
    'W': 'Public Affairs',
    'X': 'Religious',
    'Y': 'Mutual Benefit',
    'Z': 'Unknown'
  };
  return `${code} · ${labelMap[letter] || 'Other'}`;
}

function roundRect(ctx, x, y, w, h, r) {
  if (h <= 0) return;
  r = Math.min(r, h / 2, w / 2);
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + r);
  ctx.lineTo(x + w, y + h - r);
  ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  ctx.lineTo(x + r, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}

function showToast(message, type = 'success') {
  const existing = document.querySelector('.toast');
  if (existing) existing.remove();
  
  const toast = document.createElement('div');
  toast.className = `toast ${type}`;
  toast.innerHTML = `${type === 'success' ? '✓' : '⚠'} ${message}`;
  document.body.appendChild(toast);
  
  requestAnimationFrame(() => {
    toast.classList.add('show');
    setTimeout(() => {
      toast.classList.remove('show');
      setTimeout(() => toast.remove(), 300);
    }, 2500);
  });
}

// ═══════════════════════════════════════════════════════════════════════════
// Initialize on DOM ready
// ═══════════════════════════════════════════════════════════════════════════

document.addEventListener('DOMContentLoaded', () => {
  ui.init();
});
