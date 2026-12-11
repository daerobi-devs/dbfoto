(() => {
  const API_BASE = window.location.origin;

  const state = {
    photos: [],
    activeView: 'gallery',
    activeLayout: 'all',
    searchQuery: '',
    autoRefresh: true,
    selectedPhoto: null
  };

  // Elements
  const sidebar = document.getElementById('sidebar');
  const mobileMenuBtn = document.getElementById('mobileMenuBtn');
  const navItems = document.querySelectorAll('.nav-item[data-view]');
  const viewGallery = document.getElementById('viewGallery');
  const viewIntegration = document.getElementById('viewIntegration');
  const pageTitle = document.getElementById('pageTitle');
  const sidebarCount = document.getElementById('sidebarCount');

  const serverStatusPill = document.getElementById('serverStatusPill');
  const serverStatusText = document.getElementById('serverStatusText');
  const autoRefreshToggle = document.getElementById('autoRefreshToggle');

  const searchInput = document.getElementById('searchInput');
  const refreshBtn = document.getElementById('refreshBtn');
  const testUploadInput = document.getElementById('testUploadInput');
  const layoutFilterBtns = document.querySelectorAll('#layoutFilters .pill');

  const kpiTotal = document.getElementById('kpiTotal');
  const kpiSize = document.getElementById('kpiSize');
  const kpiTopLayout = document.getElementById('kpiTopLayout');
  const kpiLastTime = document.getElementById('kpiLastTime');
  const resultCount = document.getElementById('resultCount');
  const photoGrid = document.getElementById('photoGrid');
  const emptyState = document.getElementById('emptyState');

  const endpointUrlDisplay = document.getElementById('endpointUrlDisplay');
  const integrationSnippet = document.getElementById('integrationSnippet');
  const copyEndpointBtn = document.getElementById('copyEndpointBtn');
  const copySnippetBtn = document.getElementById('copySnippetBtn');

  const lightboxModal = document.getElementById('lightboxModal');
  const modalFilename = document.getElementById('modalFilename');
  const modalMeta = document.getElementById('modalMeta');
  const modalImage = document.getElementById('modalImage');
  const modalDownloadBtn = document.getElementById('modalDownloadBtn');
  const modalDeleteBtn = document.getElementById('modalDeleteBtn');
  const closeModalBtn = document.getElementById('closeModalBtn');
  const toastEl = document.getElementById('toast');

  let toastTimer = null;

  function showToast(message) {
    toastEl.textContent = message;
    toastEl.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      toastEl.hidden = true;
    }, 2600);
  }

  function formatBytes(bytes) {
    if (!bytes || bytes <= 0) return '0 KB';
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  }

  function formatTime(isoString) {
    if (!isoString) return '-';
    const d = new Date(isoString);
    return d.toLocaleString('id-ID', {
      day: '2-digit',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit'
    });
  }

  function setOnlineStatus(isOnline) {
    if (isOnline) {
      serverStatusPill.classList.remove('offline');
      serverStatusText.textContent = 'Endpoint Aktif';
    } else {
      serverStatusPill.classList.add('offline');
      serverStatusText.textContent = 'Koneksi Terputus';
    }
  }

  async function fetchPhotos() {
    try {
      const res = await fetch(`${API_BASE}/api/photos`);
      if (!res.ok) throw new Error('Failed to fetch photos');
      const data = await res.json();
      state.photos = Array.isArray(data.photos) ? data.photos : [];
      setOnlineStatus(true);
      updateKPIs(data.stats || {});
      renderPhotos();
    } catch (_) {
      setOnlineStatus(false);
    }
  }

  function updateKPIs(stats) {
    const total = stats.total ?? state.photos.length;
    const totalBytes = stats.totalBytes ?? state.photos.reduce((acc, p) => acc + (p.size || 0), 0);

    sidebarCount.textContent = total;
    kpiTotal.textContent = total;
    kpiSize.textContent = formatBytes(totalBytes);

    if (state.photos.length === 0) {
      kpiTopLayout.textContent = '-';
      kpiLastTime.textContent = 'Belum ada';
      return;
    }

    const counts = {};
    for (const p of state.photos) {
      const key = p.layout || 'strip';
      counts[key] = (counts[key] || 0) + 1;
    }
    const top = Object.entries(counts).sort((a, b) => b[1] - a[1])[0];
    kpiTopLayout.textContent = top ? top[0].toUpperCase() : '-';
    kpiLastTime.textContent = formatTime(state.photos[0].createdAt);
  }

  function getFilteredPhotos() {
    const q = state.searchQuery.trim().toLowerCase();
    return state.photos.filter((item) => {
      const matchLayout =
        state.activeLayout === 'all' || (item.layout || '').toLowerCase() === state.activeLayout;
      const matchQuery =
        !q ||
        (item.filename || '').toLowerCase().includes(q) ||
        (item.layout || '').toLowerCase().includes(q) ||
        (item.source || '').toLowerCase().includes(q);
      return matchLayout && matchQuery;
    });
  }

  function renderPhotos() {
    const list = getFilteredPhotos();
    resultCount.textContent = `Menampilkan ${list.length} hasil`;

    if (list.length === 0) {
      photoGrid.innerHTML = '';
      emptyState.hidden = false;
      return;
    }

    emptyState.hidden = true;
    photoGrid.innerHTML = '';

    for (const item of list) {
      const card = document.createElement('article');
      card.className = 'photo-card';
      card.innerHTML = `
        <div class="photo-thumb" data-id="${item.id}">
          <img src="${item.url}" alt="${item.filename}" loading="lazy" />
        </div>
        <div class="photo-body">
          <div class="photo-title-row">
            <span class="photo-name" title="${item.filename}">${item.filename}</span>
            <span class="layout-tag">${item.layout || 'strip'}</span>
          </div>
          <div class="photo-meta">
            <span>${formatTime(item.createdAt)}</span>
            <span>${formatBytes(item.size)}</span>
          </div>
          <div class="photo-actions">
            <a class="btn btn-secondary" href="${item.url}" download="${item.filename}">Download</a>
            <button class="btn btn-danger btn-delete" data-id="${item.id}" type="button">Hapus</button>
          </div>
        </div>
      `;

      card.querySelector('.photo-thumb').addEventListener('click', () => openLightbox(item));
      card.querySelector('.btn-delete').addEventListener('click', () => deletePhoto(item.id));
      photoGrid.appendChild(card);
    }
  }

  function openLightbox(item) {
    state.selectedPhoto = item;
    modalFilename.textContent = item.filename;
    modalMeta.textContent = `${(item.layout || 'strip').toUpperCase()} • ${formatBytes(item.size)} • ${formatTime(item.createdAt)}`;
    modalImage.src = item.url;
    modalDownloadBtn.href = item.url;
    modalDownloadBtn.download = item.filename;
    lightboxModal.hidden = false;
  }

  function closeLightbox() {
    lightboxModal.hidden = true;
    state.selectedPhoto = null;
    modalImage.src = '';
  }

  async function deletePhoto(id) {
    try {
      const res = await fetch(`${API_BASE}/api/photos/${encodeURIComponent(id)}`, {
        method: 'DELETE'
      });
      if (!res.ok) throw new Error('Delete failed');
      if (state.selectedPhoto && state.selectedPhoto.id === id) {
        closeLightbox();
      }
      showToast('Foto berhasil dihapus');
      await fetchPhotos();
    } catch (_) {
      showToast('Gagal menghapus foto');
    }
  }

  async function handleTestUpload(file) {
    if (!file) return;
    const formData = new FormData();
    formData.append('image', file);
    formData.append('layout', 'strip');
    formData.append('source', 'dashboard-test');

    try {
      const res = await fetch(`${API_BASE}/api/upload`, {
        method: 'POST',
        body: formData
      });
      if (!res.ok) throw new Error('Upload failed');
      showToast('Test upload berhasil masuk');
      await fetchPhotos();
    } catch (_) {
      showToast('Upload gagal, cek server');
    }
  }

  function setupIntegrationPanel() {
    const uploadEndpoint = `${API_BASE}/api/upload`;
    endpointUrlDisplay.textContent = uploadEndpoint;
    integrationSnippet.textContent = `async function sendToDashboard(stripCanvas, layoutName) {
  const dataUrl = stripCanvas.toDataURL('image/png');
  const res = await fetch('${uploadEndpoint}', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      image: dataUrl,
      layout: layoutName || 'strip',
      source: 'snapbooth-web'
    })
  });
  return res.json();
}`;
  }

  function switchView(viewName) {
    state.activeView = viewName;
    navItems.forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.view === viewName);
    });

    if (viewName === 'gallery') {
      viewGallery.hidden = false;
      viewIntegration.hidden = true;
      pageTitle.textContent = 'Semua Hasil';
    } else {
      viewGallery.hidden = true;
      viewIntegration.hidden = false;
      pageTitle.textContent = 'Integrasi API';
    }

    sidebar.classList.remove('open');
  }

  // Event Listeners
  navItems.forEach((btn) => {
    btn.addEventListener('click', () => switchView(btn.dataset.view));
  });

  mobileMenuBtn.addEventListener('click', () => {
    sidebar.classList.toggle('open');
  });

  searchInput.addEventListener('input', (e) => {
    state.searchQuery = e.target.value;
    renderPhotos();
  });

  layoutFilterBtns.forEach((pill) => {
    pill.addEventListener('click', () => {
      layoutFilterBtns.forEach((p) => p.classList.remove('active'));
      pill.classList.add('active');
      state.activeLayout = pill.dataset.layout;
      renderPhotos();
    });
  });

  refreshBtn.addEventListener('click', () => {
    fetchPhotos();
    showToast('Data diperbarui');
  });

  autoRefreshToggle.addEventListener('change', (e) => {
    state.autoRefresh = e.target.checked;
    showToast(state.autoRefresh ? 'Auto-refresh aktif' : 'Auto-refresh dimatikan');
  });

  testUploadInput.addEventListener('change', (e) => {
    const file = e.target.files?.[0];
    if (file) {
      handleTestUpload(file);
      e.target.value = '';
    }
  });

  copyEndpointBtn.addEventListener('click', async () => {
    await navigator.clipboard.writeText(endpointUrlDisplay.textContent);
    showToast('URL endpoint disalin');
  });

  copySnippetBtn.addEventListener('click', async () => {
    await navigator.clipboard.writeText(integrationSnippet.textContent);
    showToast('Snippet integrasi disalin');
  });

  closeModalBtn.addEventListener('click', closeLightbox);
  lightboxModal.addEventListener('click', (e) => {
    if (e.target === lightboxModal) closeLightbox();
  });

  modalDeleteBtn.addEventListener('click', () => {
    if (state.selectedPhoto) deletePhoto(state.selectedPhoto.id);
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !lightboxModal.hidden) closeLightbox();
  });

  // Init
  setupIntegrationPanel();
  fetchPhotos();
  setInterval(() => {
    if (state.autoRefresh && state.activeView === 'gallery') {
      fetchPhotos();
    }
  }, 5000);
})();
