const btnOpenCamera = document.getElementById('btnOpenCamera');
  const btnCloseCamera = document.getElementById('btnCloseCamera');
  const btnCapture = document.getElementById('btnCapture');
  const fileInput = document.getElementById('fileInput');
  const cameraBox = document.getElementById('cameraBox');
  const cropBox = document.getElementById('cropBox');
  const video = document.getElementById('video');
  const cropCanvas = document.getElementById('cropCanvas');
  const ctx = cropCanvas.getContext('2d');
  const btnApplyScan = document.getElementById('btnApplyScan');
  const btnCancelCrop = document.getElementById('btnCancelCrop');
  const btnAutoDetect = document.getElementById('btnAutoDetect');
  const btnExportPdf = document.getElementById('btnExportPdf');
  const pagesGrid = document.getElementById('pagesGrid');
  const pageCount = document.getElementById('pageCount');
  const emptyState = document.getElementById('emptyState');
  const dropZone = document.getElementById('dropZone');
  const toolScan = document.getElementById('toolScan');
  const toolImport = document.getElementById('toolImport');
  const toolExport = document.getElementById('toolExport');
  const toolPages = document.getElementById('toolPages');
  const recentSection = document.getElementById('recent');
  const statusMsg = document.getElementById('statusMsg');
  const pdfName = document.getElementById('pdfName');

  const databaseName = 'camsken-scanner';
  const databaseVersion = 1;
  const documentStore = 'documents';
  const savedDocumentKey = 'current';
  let stream = null;
  let sourceCanvas = document.createElement('canvas');
  let corners = [];
  let draggingIdx = -1;
  let currentFilter = 'auto';
  let pages = [];
  let uploadQueue = [];
  let documentDatabasePromise;
  let documentReady = false;
  let pendingSave = Promise.resolve();

  function openDocumentDatabase() {
    if (!documentDatabasePromise) {
      documentDatabasePromise = new Promise((resolve, reject) => {
        if (!window.indexedDB) {
          reject(new Error('Penyimpanan lokal tidak didukung browser ini.'));
          return;
        }
        const request = window.indexedDB.open(databaseName, databaseVersion);
        request.onupgradeneeded = () => {
          if (!request.result.objectStoreNames.contains(documentStore)) {
            request.result.createObjectStore(documentStore);
          }
        };
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error || new Error('Database lokal gagal dibuka.'));
        request.onblocked = () => reject(new Error('Database lokal sedang digunakan tab lain.'));
      });
    }
    return documentDatabasePromise;
  }

  function loadSavedDocument() {
    return openDocumentDatabase().then(database => new Promise((resolve, reject) => {
      const transaction = database.transaction(documentStore, 'readonly');
      const request = transaction.objectStore(documentStore).get(savedDocumentKey);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error || new Error('Dokumen lokal gagal dibaca.'));
    }));
  }

  function saveDocument() {
    const snapshot = { pages: pages.slice(), pdfName: pdfName.value };
    pendingSave = pendingSave
      .then(() => openDocumentDatabase())
      .then(database => new Promise((resolve, reject) => {
        const transaction = database.transaction(documentStore, 'readwrite');
        transaction.objectStore(documentStore).put(snapshot, savedDocumentKey);
        transaction.oncomplete = resolve;
        transaction.onerror = () => reject(transaction.error || new Error('Perubahan tidak dapat disimpan.'));
        transaction.onabort = () => reject(transaction.error || new Error('Penyimpanan dibatalkan.'));
      }))
      .catch(error => {
        statusMsg.textContent = 'Dokumen hanya tersedia selama tab ini terbuka karena penyimpanan lokal gagal: ' +
          (error.message || 'ruang penyimpanan mungkin penuh.');
      });
    return pendingSave;
  }

  async function restoreSavedDocument() {
    try {
      const saved = await loadSavedDocument();
      if (saved && Array.isArray(saved.pages) && saved.pages.every(page => typeof page === 'string')) {
        pages = saved.pages;
        if (typeof saved.pdfName === 'string' && saved.pdfName.trim()) pdfName.value = saved.pdfName;
        renderPages();
        if (pages.length) {
          statusMsg.textContent = pages.length + ' halaman dipulihkan dari penyimpanan lokal di perangkat ini.';
        }
      }
    } catch (error) {
      statusMsg.textContent = 'Penyimpanan lokal tidak tersedia; hasil scan hanya tersimpan selama tab ini terbuka: ' +
        (error.message || 'periksa dukungan browser.');
    } finally {
      documentReady = true;
      processNextUpload();
    }
  }

  btnOpenCamera.addEventListener('click', async () => {
    await restorePromise;
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      statusMsg.textContent = 'Browser ini tidak mendukung kamera. Pilih gambar dari galeri.';
      return;
    }
    btnOpenCamera.disabled = true;
    statusMsg.textContent = 'Meminta akses kamera...';
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } },
        audio: false
      });
      video.srcObject = stream;
      cameraBox.style.display = 'flex';
      cropBox.style.display = 'none';
      statusMsg.textContent = 'Arahkan kamera ke dokumen lalu tekan "Ambil Foto".';
    } catch (err) {
      const reason = err && err.message ? err.message : 'akses ditolak atau kamera tidak tersedia';
      statusMsg.textContent = 'Kamera tidak bisa dibuka: ' + reason + '. Pastikan halaman memakai HTTPS/localhost, atau gunakan Galeri.';
    } finally {
      btnOpenCamera.disabled = false;
    }
  });

  function stopCamera() {
    if (stream) {
      stream.getTracks().forEach(track => track.stop());
      stream = null;
    }
    video.srcObject = null;
    cameraBox.style.display = 'none';
  }

  btnCloseCamera.addEventListener('click', () => {
    stopCamera();
    statusMsg.textContent = 'Kamera ditutup.';
  });

  window.addEventListener('pagehide', stopCamera);

  btnCapture.addEventListener('click', () => {
    if (!video.videoWidth || !video.videoHeight) {
      statusMsg.textContent = 'Kamera belum siap. Tunggu sebentar lalu coba lagi.';
      return;
    }
    const snapshot = document.createElement('canvas');
    snapshot.width = video.videoWidth;
    snapshot.height = video.videoHeight;
    const snapshotContext = snapshot.getContext('2d');
    if (!snapshotContext) {
      statusMsg.textContent = 'Tidak dapat mengambil gambar dari kamera.';
      return;
    }
    snapshotContext.drawImage(video, 0, 0);
    stopCamera();
    loadIntoCropper(snapshot);
  });

  fileInput.addEventListener('change', () => {
    const files = Array.from(fileInput.files || []);
    fileInput.value = '';
    if (files.length) enqueueImages(files);
  });

  function enqueueImages(files) {
    const images = files.filter(file => file.type.startsWith('image/'));
    if (!images.length) {
      statusMsg.textContent = 'Tidak ada gambar yang didukung. Pilih atau seret file gambar.';
      return;
    }
    if (images.length < files.length) {
      statusMsg.textContent = 'File selain gambar diabaikan. Menambahkan ' + images.length + ' gambar ke antrean.';
    }
    uploadQueue.push(...images);
    if (stream) stopCamera();
    if (cropBox.style.display === 'flex') {
      statusMsg.textContent = images.length + ' gambar ditambahkan ke antrean scan.';
      return;
    }
    processNextUpload();
  }

  ['dragenter', 'dragover'].forEach(eventName => {
    dropZone.addEventListener(eventName, event => {
      event.preventDefault();
      dropZone.classList.add('dragging');
    });
  });
  ['dragleave', 'drop'].forEach(eventName => {
    dropZone.addEventListener(eventName, event => {
      event.preventDefault();
      if (eventName === 'drop' || !dropZone.contains(event.relatedTarget)) {
        dropZone.classList.remove('dragging');
      }
    });
  });
  dropZone.addEventListener('drop', event => {
    enqueueImages(Array.from(event.dataTransfer.files || []));
  });

  document.addEventListener('paste', event => {
    const pastedImages = Array.from(event.clipboardData && event.clipboardData.items || [])
      .filter(item => item.type.startsWith('image/'))
      .map(item => item.getAsFile())
      .filter(Boolean);
    if (!pastedImages.length) return;
    event.preventDefault();
    enqueueImages(pastedImages);
  });

  toolScan.addEventListener('click', () => btnOpenCamera.click());
  toolImport.addEventListener('click', () => fileInput.click());
  toolExport.addEventListener('click', () => {
    if (!toolExport.disabled) btnExportPdf.click();
  });
  function activateNavigation(hash) {
    document.querySelectorAll('.side-nav a').forEach(link => {
      link.classList.toggle('active', link.getAttribute('href') === hash);
    });
  }

  toolPages.addEventListener('click', () => {
    activateNavigation('#recent');
    recentSection.scrollIntoView({ behavior: 'smooth', block: 'start' });
  });
  document.querySelectorAll('.side-nav a').forEach(link => {
    link.addEventListener('click', () => activateNavigation(link.getAttribute('href')));
  });

  function processNextUpload() {
    if (!documentReady) return;
    const file = uploadQueue.shift();
    if (!file) return;
    statusMsg.textContent = 'Membuka ' + file.name + '...';
    const image = new Image();
    image.src = URL.createObjectURL(file);
    image.onload = () => {
      URL.revokeObjectURL(image.src);
      loadIntoCropper(image);
    };
    image.onerror = () => {
      URL.revokeObjectURL(image.src);
      statusMsg.textContent = 'Gambar "' + file.name + '" tidak dapat dibuka. Memproses file berikutnya.';
      processNextUpload();
    };
  }

  function findDocumentCorners(canvas) {
    const maxSide = 320;
    const scale = Math.min(1, maxSide / Math.max(canvas.width, canvas.height));
    const width = Math.max(1, Math.round(canvas.width * scale));
    const height = Math.max(1, Math.round(canvas.height * scale));
    const sample = document.createElement('canvas');
    sample.width = width;
    sample.height = height;
    const sampleContext = sample.getContext('2d', { willReadFrequently: true });
    if (!sampleContext) return null;
    sampleContext.drawImage(canvas, 0, 0, width, height);
    const pixels = sampleContext.getImageData(0, 0, width, height).data;
    const histogram = new Uint32Array(256);
    const luminance = new Uint8Array(width * height);
    for (let i = 0, pixel = 0; i < pixels.length; i += 4, pixel += 1) {
      const value = Math.round(0.299 * pixels[i] + 0.587 * pixels[i + 1] + 0.114 * pixels[i + 2]);
      luminance[pixel] = value;
      histogram[value] += 1;
    }

    const total = luminance.length;
    let totalBrightness = 0;
    for (let value = 0; value < 256; value += 1) totalBrightness += value * histogram[value];
    let backgroundWeight = 0;
    let backgroundBrightness = 0;
    let bestVariance = -1;
    let threshold = 150;
    for (let value = 0; value < 256; value += 1) {
      backgroundWeight += histogram[value];
      if (!backgroundWeight) continue;
      const foregroundWeight = total - backgroundWeight;
      if (!foregroundWeight) break;
      backgroundBrightness += value * histogram[value];
      const difference = backgroundBrightness / backgroundWeight -
        (totalBrightness - backgroundBrightness) / foregroundWeight;
      const variance = backgroundWeight * foregroundWeight * difference * difference;
      if (variance > bestVariance) {
        bestVariance = variance;
        threshold = value;
      }
    }
    threshold = Math.min(245, Math.max(135, threshold + 10));

    const visited = new Uint8Array(total);
    const queue = new Int32Array(total);
    let bestComponent = null;
    const minArea = total * 0.06;
    const maxArea = total * 0.94;
    for (let start = 0; start < total; start += 1) {
      if (visited[start] || luminance[start] < threshold) continue;
      let head = 0;
      let tail = 0;
      queue[tail++] = start;
      visited[start] = 1;
      let minX = width, minY = height, maxX = 0, maxY = 0, area = 0;
      let minSum = Infinity, maxSum = -Infinity, minDifference = Infinity, maxDifference = -Infinity;
      let topLeft, topRight, bottomRight, bottomLeft;
      let touchesEdge = false;
      while (head < tail) {
        const index = queue[head++];
        const x = index % width;
        const y = Math.floor(index / width);
        const sum = x + y;
        const difference = x - y;
        area += 1;
        minX = Math.min(minX, x);
        minY = Math.min(minY, y);
        maxX = Math.max(maxX, x);
        maxY = Math.max(maxY, y);
        if (x <= 1 || y <= 1 || x >= width - 2 || y >= height - 2) touchesEdge = true;
        if (sum < minSum) { minSum = sum; topLeft = { x, y }; }
        if (difference > maxDifference) { maxDifference = difference; topRight = { x, y }; }
        if (sum > maxSum) { maxSum = sum; bottomRight = { x, y }; }
        if (difference < minDifference) { minDifference = difference; bottomLeft = { x, y }; }

        for (let offsetY = -1; offsetY <= 1; offsetY += 1) {
          for (let offsetX = -1; offsetX <= 1; offsetX += 1) {
            if (!offsetX && !offsetY) continue;
            const nextX = x + offsetX;
            const nextY = y + offsetY;
            if (nextX < 0 || nextY < 0 || nextX >= width || nextY >= height) continue;
            const next = nextY * width + nextX;
            if (!visited[next] && luminance[next] >= threshold) {
              visited[next] = 1;
              queue[tail++] = next;
            }
          }
        }
      }

      const boxWidth = maxX - minX + 1;
      const boxHeight = maxY - minY + 1;
      if (touchesEdge || area < minArea || area > maxArea ||
          boxWidth < width * 0.25 || boxHeight < height * 0.25 ||
          area / (boxWidth * boxHeight) < 0.35) continue;
      const centerX = (minX + maxX) / 2;
      const centerY = (minY + maxY) / 2;
      const expand = 2;
      const expandCorner = point => ({
        x: Math.max(0, Math.min(width - 1, point.x + Math.sign(point.x - centerX) * expand)),
        y: Math.max(0, Math.min(height - 1, point.y + Math.sign(point.y - centerY) * expand))
      });
      const candidate = [topLeft, topRight, bottomRight, bottomLeft].map(expandCorner);
      if (!isValidQuadrilateral(candidate)) continue;
      if (!bestComponent || area > bestComponent.area) bestComponent = { area, corners: candidate };
    }
    if (!bestComponent) return null;
    return bestComponent.corners.map(point => ({
      x: point.x / scale,
      y: point.y / scale
    }));
  }

  function loadIntoCropper(image) {
    if (!image.naturalWidth || !image.naturalHeight) {
      statusMsg.textContent = 'Gambar kosong atau tidak didukung.';
      processNextUpload();
      return;
    }
    const maxPixels = 16000000;
    const scaleToMemory = Math.min(1, 5000 / Math.max(image.naturalWidth, image.naturalHeight),
      Math.sqrt(maxPixels / (image.naturalWidth * image.naturalHeight)));
    sourceCanvas.width = Math.max(1, Math.round(image.naturalWidth * scaleToMemory));
    sourceCanvas.height = Math.max(1, Math.round(image.naturalHeight * scaleToMemory));
    const sourceContext = sourceCanvas.getContext('2d', { willReadFrequently: true });
    if (!sourceContext) {
      statusMsg.textContent = 'Browser tidak dapat memproses gambar ini.';
      processNextUpload();
      return;
    }
    sourceContext.drawImage(image, 0, 0, sourceCanvas.width, sourceCanvas.height);

    const maxW = Math.max(180, Math.min(900, window.innerWidth - 60));
    const maxH = Math.max(180, Math.min(650, window.innerHeight * 0.55));
    const scale = Math.min(1, maxW / sourceCanvas.width, maxH / sourceCanvas.height);
    cropCanvas.width = Math.max(1, Math.round(sourceCanvas.width * scale));
    cropCanvas.height = Math.max(1, Math.round(sourceCanvas.height * scale));
    const detected = findDocumentCorners(sourceCanvas);
    if (detected) {
      corners = detected.map(point => ({
        x: point.x * cropCanvas.width / sourceCanvas.width,
        y: point.y * cropCanvas.height / sourceCanvas.height
      }));
    } else {
      const pad = Math.min(2,
        Math.max(0, (Math.min(cropCanvas.width, cropCanvas.height) - 1) / 2));
      corners = [
        { x: pad, y: pad },
        { x: cropCanvas.width - pad, y: pad },
        { x: cropCanvas.width - pad, y: cropCanvas.height - pad },
        { x: pad, y: cropCanvas.height - pad }
      ];
    }
    currentFilter = 'auto';
    document.querySelectorAll('.filters button').forEach(button => {
      button.classList.toggle('active', button.dataset.filter === currentFilter);
    });
    cameraBox.style.display = 'none';
    cropBox.style.display = 'flex';
    drawCropOverlay();
    statusMsg.textContent = detected
      ? 'Tepi dokumen terdeteksi otomatis. Periksa titik biru dan sesuaikan bila perlu.'
      : 'Tepi belum terdeteksi otomatis. Atur titik biru ke sudut kertas secara manual.';
    if (uploadQueue.length) statusMsg.textContent += ' ' + uploadQueue.length + ' gambar menunggu.';
  }

  function drawCropOverlay() {
    ctx.clearRect(0, 0, cropCanvas.width, cropCanvas.height);
    ctx.drawImage(sourceCanvas, 0, 0, cropCanvas.width, cropCanvas.height);
    ctx.beginPath();
    ctx.moveTo(corners[0].x, corners[0].y);
    corners.slice(1).forEach(point => ctx.lineTo(point.x, point.y));
    ctx.closePath();
    ctx.strokeStyle = '#38bdf8';
    ctx.lineWidth = Math.max(2, cropCanvas.width / 300);
    ctx.stroke();
    ctx.fillStyle = 'rgba(56, 189, 248, 0.15)';
    ctx.fill();
    corners.forEach(point => {
      ctx.beginPath();
      ctx.arc(point.x, point.y, 12, 0, Math.PI * 2);
      ctx.fillStyle = '#0284c7';
      ctx.fill();
      ctx.lineWidth = 2;
      ctx.strokeStyle = '#fff';
      ctx.stroke();
    });
  }

  function getPointerPos(event) {
    const rect = cropCanvas.getBoundingClientRect();
    const clientX = event.touches ? event.touches[0].clientX : event.clientX;
    const clientY = event.touches ? event.touches[0].clientY : event.clientY;
    return {
      x: (clientX - rect.left) * cropCanvas.width / rect.width,
      y: (clientY - rect.top) * cropCanvas.height / rect.height
    };
  }

  function onStart(event) {
    const pos = getPointerPos(event);
    draggingIdx = corners.findIndex(point => Math.hypot(point.x - pos.x, point.y - pos.y) < 28);
    if (draggingIdx !== -1) event.preventDefault();
  }

  function onMove(event) {
    if (draggingIdx === -1) return;
    event.preventDefault();
    const pos = getPointerPos(event);
    corners[draggingIdx] = {
      x: Math.max(0, Math.min(cropCanvas.width, pos.x)),
      y: Math.max(0, Math.min(cropCanvas.height, pos.y))
    };
    drawCropOverlay();
  }

  function onEnd() { draggingIdx = -1; }

  cropCanvas.addEventListener('mousedown', onStart);
  window.addEventListener('mousemove', onMove);
  window.addEventListener('mouseup', onEnd);
  cropCanvas.addEventListener('touchstart', onStart, { passive: false });
  window.addEventListener('touchmove', onMove, { passive: false });
  window.addEventListener('touchend', onEnd);

  document.querySelectorAll('.filters button').forEach(button => {
    button.addEventListener('click', () => {
      document.querySelectorAll('.filters button').forEach(item => item.classList.remove('active'));
      button.classList.add('active');
      currentFilter = button.dataset.filter;
    });
  });

  btnAutoDetect.addEventListener('click', () => {
    const detected = findDocumentCorners(sourceCanvas);
    if (!detected) {
      statusMsg.textContent = 'Batas kertas belum bisa dikenali. Coba letakkan kertas di permukaan yang lebih kontras, lalu atur titik biru secara manual.';
      return;
    }
    corners = detected.map(point => ({
      x: point.x * cropCanvas.width / sourceCanvas.width,
      y: point.y * cropCanvas.height / sourceCanvas.height
    }));
    drawCropOverlay();
    statusMsg.textContent = 'Batas kertas ditemukan. Periksa dan sesuaikan titik biru jika belum tepat.';
  });

  function isValidQuadrilateral(points) {
    let direction = 0;
    for (let i = 0; i < points.length; i += 1) {
      const a = points[i];
      const b = points[(i + 1) % points.length];
      const c = points[(i + 2) % points.length];
      const cross = (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x);
      if (Math.abs(cross) < 0.01) return false;
      const sign = Math.sign(cross);
      if (direction && sign !== direction) return false;
      direction = sign;
    }
    const area = Math.abs(points.reduce((sum, point, index) => {
      const next = points[(index + 1) % points.length];
      return sum + point.x * next.y - next.x * point.y;
    }, 0) / 2);
    return area >= 100;
  }

  function solveLinearSystem(matrix, values) {
    const size = values.length;
    const rows = matrix.map((row, index) => row.concat(values[index]));
    for (let col = 0; col < size; col += 1) {
      let pivot = col;
      for (let row = col + 1; row < size; row += 1) {
        if (Math.abs(rows[row][col]) > Math.abs(rows[pivot][col])) pivot = row;
      }
      if (Math.abs(rows[pivot][col]) < 1e-10) throw new Error('Sudut dokumen tidak valid.');
      [rows[col], rows[pivot]] = [rows[pivot], rows[col]];
      const divisor = rows[col][col];
      for (let j = col; j <= size; j += 1) rows[col][j] /= divisor;
      for (let row = 0; row < size; row += 1) {
        if (row === col) continue;
        const factor = rows[row][col];
        for (let j = col; j <= size; j += 1) rows[row][j] -= factor * rows[col][j];
      }
    }
    return rows.map(row => row[size]);
  }

  function getPerspectiveTransform(from, to) {
    const matrix = [];
    const values = [];
    from.forEach((point, index) => {
      const { x, y } = point;
      const target = to[index];
      matrix.push([x, y, 1, 0, 0, 0, -target.x * x, -target.x * y]);
      values.push(target.x);
      matrix.push([0, 0, 0, x, y, 1, -target.y * x, -target.y * y]);
      values.push(target.y);
    });
    return solveLinearSystem(matrix, values);
  }

  function sampleBilinear(data, width, height, x, y, channel) {
    const x0 = Math.floor(x);
    const y0 = Math.floor(y);
    const x1 = Math.min(width - 1, x0 + 1);
    const y1 = Math.min(height - 1, y0 + 1);
    const dx = x - x0;
    const dy = y - y0;
    const top = data[(y0 * width + x0) * 4 + channel] * (1 - dx) +
      data[(y0 * width + x1) * 4 + channel] * dx;
    const bottom = data[(y1 * width + x0) * 4 + channel] * (1 - dx) +
      data[(y1 * width + x1) * 4 + channel] * dx;
    return top * (1 - dy) + bottom * dy;
  }

  function getLocalPaperMap(data, width, height) {
    const columns = Math.min(64, Math.max(1, Math.ceil(width / 96)));
    const rows = Math.min(64, Math.max(1, Math.ceil(height / 96)));
    const levels = new Float32Array(columns * rows);
    const samples = [];

    for (let row = 0; row < rows; row += 1) {
      const top = Math.floor(row * height / rows);
      const bottom = Math.max(top + 1, Math.floor((row + 1) * height / rows));
      for (let column = 0; column < columns; column += 1) {
        const left = Math.floor(column * width / columns);
        const right = Math.max(left + 1, Math.floor((column + 1) * width / columns));
        samples.length = 0;
        for (let sampleY = 0; sampleY < 5; sampleY += 1) {
          const y = Math.min(height - 1, top + Math.floor((bottom - top - 1) * sampleY / 4));
          for (let sampleX = 0; sampleX < 5; sampleX += 1) {
            const x = Math.min(width - 1, left + Math.floor((right - left - 1) * sampleX / 4));
            const index = (y * width + x) * 4;
            samples.push(0.299 * data[index] + 0.587 * data[index + 1] + 0.114 * data[index + 2]);
          }
        }
        samples.sort((a, b) => a - b);
        levels[row * columns + column] = samples[Math.floor(samples.length * 0.8)];
      }
    }

    const sortedLevels = Array.from(levels).sort((a, b) => a - b);
    return {
      columns,
      rows,
      levels,
      target: Math.max(225, Math.min(255, sortedLevels[Math.floor(sortedLevels.length * 0.8)]))
    };
  }

  function sampleLocalPaper(map, x, y, width, height) {
    const gridX = Math.max(0, Math.min(map.columns - 1, (x + 0.5) * map.columns / width - 0.5));
    const gridY = Math.max(0, Math.min(map.rows - 1, (y + 0.5) * map.rows / height - 0.5));
    const x0 = Math.floor(gridX);
    const y0 = Math.floor(gridY);
    const x1 = Math.min(map.columns - 1, x0 + 1);
    const y1 = Math.min(map.rows - 1, y0 + 1);
    const dx = gridX - x0;
    const dy = gridY - y0;
    const top = map.levels[y0 * map.columns + x0] * (1 - dx) +
      map.levels[y0 * map.columns + x1] * dx;
    const bottom = map.levels[y1 * map.columns + x0] * (1 - dx) +
      map.levels[y1 * map.columns + x1] * dx;
    return top * (1 - dy) + bottom * dy;
  }

  function sharpenDocumentPixels(data, width, height) {
    const rowLength = width * 4;
    const readRow = y => data.slice(y * rowLength, (y + 1) * rowLength);
    let previous = readRow(0);
    let current = readRow(0);
    let next = readRow(Math.min(1, height - 1));

    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const i = x * 4;
        const left = Math.max(0, i - 4);
        const right = Math.min(rowLength - 4, i + 4);
        const gray = 0.299 * current[i] + 0.587 * current[i + 1] + 0.114 * current[i + 2];
        const surrounding = (
          0.299 * current[left] + 0.587 * current[left + 1] + 0.114 * current[left + 2] +
          0.299 * current[right] + 0.587 * current[right + 1] + 0.114 * current[right + 2] +
          0.299 * previous[i] + 0.587 * previous[i + 1] + 0.114 * previous[i + 2] +
          0.299 * next[i] + 0.587 * next[i + 1] + 0.114 * next[i + 2]
        ) / 4;
        const detail = gray - surrounding;
        if (Math.abs(detail) < 4) continue;
        const adjustment = detail * 0.3;
        data[y * rowLength + i] = current[i] + adjustment;
        data[y * rowLength + i + 1] = current[i + 1] + adjustment;
        data[y * rowLength + i + 2] = current[i + 2] + adjustment;
      }

      previous = current;
      current = next;
      next = readRow(Math.min(y + 2, height - 1));
    }
  }

  function applyFilter(imageData) {
    const data = imageData.data;
    if (currentFilter === 'original') return;
    if (currentFilter === 'auto') {
      const width = imageData.width;
      const height = imageData.height;
      const paperMap = getLocalPaperMap(data, width, height);
      for (let y = 0; y < height; y += 1) {
        for (let x = 0; x < width; x += 1) {
          const i = (y * width + x) * 4;
          const paper = sampleLocalPaper(paperMap, x, y, width, height);
          const gain = Math.max(0.85, Math.min(1.4, paperMap.target / Math.max(100, paper)));
          data[i] = Math.min(255, data[i] * gain);
          data[i + 1] = Math.min(255, data[i + 1] * gain);
          data[i + 2] = Math.min(255, data[i + 2] * gain);
        }
      }

      const histogram = new Uint32Array(256);
      for (let i = 0; i < data.length; i += 4) {
        histogram[Math.round(0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2])] += 1;
      }
      const lowTarget = data.length / 4 * 0.02;
      const highTarget = data.length / 4 * 0.98;
      let low = 0, high = 255, cumulative = 0;
      for (let value = 0; value < 256; value += 1) {
        cumulative += histogram[value];
        if (cumulative >= lowTarget) { low = value; break; }
      }
      cumulative = 0;
      for (let value = 0; value < 256; value += 1) {
        cumulative += histogram[value];
        if (cumulative >= highTarget) { high = value; break; }
      }
      if (high - low < 16) return;
      const range = high - low;
      for (let i = 0; i < data.length; i += 4) {
        const gray = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
        const factor = Math.max(0, Math.min(255, (gray - low) * 255 / range)) / Math.max(1, gray);
        data[i] = Math.min(255, data[i] * factor);
        data[i + 1] = Math.min(255, data[i + 1] * factor);
        data[i + 2] = Math.min(255, data[i + 2] * factor);
      }
      sharpenDocumentPixels(data, width, height);
      return;
    }
    if (currentFilter === 'bw') {
      const width = imageData.width;
      const height = imageData.height;
      const paperMap = getLocalPaperMap(data, width, height);
      for (let y = 0; y < height; y += 1) {
        for (let x = 0; x < width; x += 1) {
          const i = (y * width + x) * 4;
          const gray = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
          const paper = sampleLocalPaper(paperMap, x, y, width, height);
          const value = gray > Math.max(105, paper - 28) ? 255 : 0;
          data[i] = data[i + 1] = data[i + 2] = value;
        }
      }
      return;
    }
    for (let i = 0; i < data.length; i += 4) {
      if (currentFilter === 'grayscale') {
        const gray = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
        data[i] = data[i + 1] = data[i + 2] = gray;
      } else if (currentFilter === 'magic') {
        for (let channel = 0; channel < 3; channel += 1) {
          data[i + channel] = Math.max(0, Math.min(255, (data[i + channel] - 128) * 1.45 + 150));
        }
      }
    }
    if (currentFilter === 'grayscale') {
      sharpenDocumentPixels(data, imageData.width, imageData.height);
    }
  }

  btnApplyScan.addEventListener('click', () => {
    if (!isValidQuadrilateral(corners)) {
      statusMsg.textContent = 'Empat titik harus membentuk area dokumen yang tidak menyilang. Atur kembali sudutnya.';
      return;
    }
    btnApplyScan.disabled = true;
    try {
      const scaleX = sourceCanvas.width / cropCanvas.width;
      const scaleY = sourceCanvas.height / cropCanvas.height;
      const sourcePoints = corners.map(point => ({ x: point.x * scaleX, y: point.y * scaleY }));
      const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
      let width = Math.min(5000, Math.max(1, Math.round(Math.max(
        distance(sourcePoints[0], sourcePoints[1]), distance(sourcePoints[3], sourcePoints[2])
      ))));
      let height = Math.min(5000, Math.max(1, Math.round(Math.max(
        distance(sourcePoints[0], sourcePoints[3]), distance(sourcePoints[1], sourcePoints[2])
      ))));
      const outputScale = Math.min(1, Math.sqrt(16000000 / (width * height)));
      width = Math.max(1, Math.round(width * outputScale));
      height = Math.max(1, Math.round(height * outputScale));
      const destinationPoints = [
        { x: 0, y: 0 }, { x: width - 1, y: 0 },
        { x: width - 1, y: height - 1 }, { x: 0, y: height - 1 }
      ];
      const transform = getPerspectiveTransform(destinationPoints, sourcePoints);
      const sourceContext = sourceCanvas.getContext('2d', { willReadFrequently: true });
      const sourcePixels = sourceContext.getImageData(0, 0, sourceCanvas.width, sourceCanvas.height).data;
      const output = document.createElement('canvas');
      output.width = width;
      output.height = height;
      const outputContext = output.getContext('2d');
      const outputPixels = outputContext.createImageData(width, height);
      const [a, b, c, d, e, f, g, h] = transform;
      for (let y = 0; y < height; y += 1) {
        for (let x = 0; x < width; x += 1) {
          const denominator = g * x + h * y + 1;
          const sourceX = (a * x + b * y + c) / denominator;
          const sourceY = (d * x + e * y + f) / denominator;
          const targetIndex = (y * width + x) * 4;
          for (let channel = 0; channel < 4; channel += 1) {
            outputPixels.data[targetIndex + channel] = sampleBilinear(
              sourcePixels, sourceCanvas.width, sourceCanvas.height,
              Math.max(0, Math.min(sourceCanvas.width - 1, sourceX)),
              Math.max(0, Math.min(sourceCanvas.height - 1, sourceY)), channel
            );
          }
        }
      }
      applyFilter(outputPixels);
      outputContext.putImageData(outputPixels, 0, 0);
      pages.push(output.toDataURL('image/jpeg', 0.92));
      saveDocument();
      cropBox.style.display = 'none';
      renderPages();
      statusMsg.textContent = 'Halaman berhasil diluruskan dan ditambahkan.';
      processNextUpload();
    } catch (error) {
      statusMsg.textContent = 'Gagal memproses gambar: ' + (error.message || 'memori browser tidak mencukupi.');
    } finally {
      btnApplyScan.disabled = false;
    }
  });

  btnCancelCrop.addEventListener('click', () => {
    cropBox.style.display = 'none';
    statusMsg.textContent = uploadQueue.length
      ? 'Pemindaian dibatalkan. Menyiapkan gambar berikutnya.'
      : 'Pemindaian dibatalkan.';
    processNextUpload();
  });

  function rotatePage(index) {
    const image = new Image();
    image.onload = () => {
      const rotated = document.createElement('canvas');
      rotated.width = image.naturalHeight;
      rotated.height = image.naturalWidth;
      const context = rotated.getContext('2d');
      context.translate(rotated.width / 2, rotated.height / 2);
      context.rotate(Math.PI / 2);
      context.drawImage(image, -image.naturalWidth / 2, -image.naturalHeight / 2);
      pages[index] = rotated.toDataURL('image/jpeg', 0.92);
      renderPages();
      saveDocument();
    };
    image.onerror = () => {
      statusMsg.textContent = 'Halaman tidak dapat diputar.';
    };
    image.src = pages[index];
  }

  function renderPages() {
    pagesGrid.replaceChildren();
    pageCount.textContent = pages.length;
    emptyState.hidden = pages.length > 0;
    btnExportPdf.disabled = pages.length === 0;
    toolExport.disabled = pages.length === 0;
    pages.forEach((src, index) => {
      const card = document.createElement('div');
      card.className = 'page-card';
      const image = document.createElement('img');
      image.src = src;
      image.alt = 'Pratinjau halaman ' + (index + 1);
      const actions = document.createElement('div');
      actions.className = 'page-actions';
      const label = document.createElement('span');
      label.textContent = 'Hal. ' + (index + 1);
      actions.appendChild(label);

      const addAction = (text, accessibleName, className, action, disabled) => {
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent = text;
        button.setAttribute('aria-label', accessibleName);
        if (className) button.className = className;
        button.disabled = disabled;
        button.addEventListener('click', action);
        actions.appendChild(button);
      };
      addAction('Naik', 'Pindahkan halaman ' + (index + 1) + ' ke atas', 'secondary', () => {
        [pages[index - 1], pages[index]] = [pages[index], pages[index - 1]];
        renderPages();
        saveDocument();
      }, index === 0);
      addAction('Turun', 'Pindahkan halaman ' + (index + 1) + ' ke bawah', 'secondary', () => {
        [pages[index + 1], pages[index]] = [pages[index], pages[index + 1]];
        renderPages();
        saveDocument();
      }, index === pages.length - 1);
      addAction('Putar', 'Putar halaman ' + (index + 1), 'secondary', () => rotatePage(index), false);
      addAction('Hapus', 'Hapus halaman ' + (index + 1), 'danger', () => {
        pages.splice(index, 1);
        renderPages();
        saveDocument();
      }, false);
      card.append(image, actions);
      pagesGrid.appendChild(card);
    });
  }

  btnExportPdf.addEventListener('click', () => {
    if (!window.jspdf || !window.jspdf.jsPDF) {
      statusMsg.textContent = 'Pustaka PDF tidak tersedia. Periksa koneksi internet lalu muat ulang halaman.';
      return;
    }
    btnExportPdf.disabled = true;
    try {
      const { jsPDF } = window.jspdf;
      const pdf = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
      const pageWidth = pdf.internal.pageSize.getWidth();
      const pageHeight = pdf.internal.pageSize.getHeight();
      pages.forEach((src, index) => {
        if (index > 0) pdf.addPage();
        const props = pdf.getImageProperties(src);
        const ratio = Math.min((pageWidth - 20) / props.width, (pageHeight - 20) / props.height);
        const imageWidth = props.width * ratio;
        const imageHeight = props.height * ratio;
        pdf.addImage(src, 'JPEG', (pageWidth - imageWidth) / 2, (pageHeight - imageHeight) / 2, imageWidth, imageHeight);
      });

      const safeName = pdfName.value.trim().replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').replace(/\.pdf$/i, '') || 'Dokumen_Scan';
      const filename = safeName + '.pdf';
      pdf.save(filename);
      statusMsg.textContent = 'File "' + filename + '" berhasil diunduh.';
    } catch (error) {
      statusMsg.textContent = 'Ekspor PDF gagal: ' + (error.message || 'terjadi kesalahan.');
    } finally {
      btnExportPdf.disabled = pages.length === 0;
    }
  });

  pdfName.addEventListener('change', saveDocument);

  const restorePromise = restoreSavedDocument();
