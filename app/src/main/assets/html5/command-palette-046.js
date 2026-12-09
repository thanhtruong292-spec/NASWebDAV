/* Lucian UX/UI Prompt #046 · MIT License (c) 2026 Seokwoooo · https://lucianlabs.dev/uxui-prompt/#046 */
(function () {
  var COMMANDS = [
    // 16 công cụ NAS
    { id: "backup", group: "Công cụ NAS", icon: "cloud-arrow-up", title: "Auto Backup & Đồng bộ", sub: "Sao lưu ảnh/video điện thoại lên NAS", kw: "auto backup sao luu dong bo anh video" },
    { id: "duplicate", group: "Công cụ NAS", icon: "bug", title: "Dọn Trùng Lặp (Rust 3 tầng)", sub: "Quét và dọn ảnh/video trùng an toàn", kw: "quet don trung lap duplicate rust sha256" },
    { id: "organizer", group: "Công cụ NAS", icon: "sparkle", title: "Phân loại Tệp AI", sub: "Tự động sắp xếp kho ảnh/video theo Năm/Tháng", kw: "phan loai ai sap xep organizer" },
    { id: "livestream", group: "Công cụ NAS", icon: "circle", title: "Ghi Livestream", sub: "Ghi hình trực tuyến TikTok, Facebook, YouTube", kw: "ghi live tiktok facebook youtube stream" },
    { id: "social", group: "Công cụ NAS", icon: "cloud-arrow-down", title: "Tải Video MXH", sub: "Tải video TikTok, Douyin, YouTube, FB về NAS", kw: "tai video mxh tiktok douyin youtube" },
    { id: "usbImport", group: "Công cụ NAS", icon: "usb", title: "Nhập dữ liệu từ USB", sub: "Chép trực tiếp ổ cứng/USB ngoài vào NAS", kw: "nhap usb o cung copy" },
    { id: "smb", group: "Công cụ NAS", icon: "folder-open", title: "Chia sẻ Samba (SMB)", sub: "Bật/tắt chia sẻ mạng nội bộ Windows/Mac", kw: "chia se samba smb windows mac" },
    { id: "docker", group: "Công cụ NAS", icon: "shipping-container", title: "Docker & Container", sub: "Theo dõi, Start/Stop container trên NAS", kw: "docker container dich vu" },
    { id: "logs", group: "Công cụ NAS", icon: "bell", title: "Nhật ký Hệ thống NAS", sub: "Xem sự kiện, cảnh báo & chia sẻ crash log", kw: "nhat ky log su kien canh bao" },
    { id: "nasBackup", group: "Công cụ NAS", icon: "floppy-disk", title: "Sao lưu Cấu hình NAS", sub: "Tạo & khôi phục bản sao lưu hệ thống NAS", kw: "sao luu cau hinh config backup restore" },
    { id: "sleepSchedule", group: "Công cụ NAS", icon: "moon-stars", title: "Lịch Ngủ Tiết Kiệm Điện", sub: "Hẹn giờ Spindown ổ cứng hoặc ngủ ban đêm", kw: "lich ngu tiet kiem dien spindown suspend" },
    { id: "bandwidth", group: "Công cụ NAS", icon: "lightning", title: "Giới hạn Băng thông", sub: "Điều chỉnh tốc độ tải lên tránh nghẽn mạng", kw: "gioi han toc do bang thong bandwidth" },
    { id: "download", group: "Công cụ NAS", icon: "magnet", title: "Tải qBittorrent / Link", sub: "Gửi link Magnet, HTTP hoặc file .torrent", kw: "tai qbittorrent magnet torrent download" },
    { id: "lanWhitelist", group: "Công cụ NAS", icon: "shield", title: "LAN Whitelist", sub: "Quản lý dải IP tin cậy truy cập nhanh", kw: "lan whitelist ip bao mat" },
    { id: "guest", group: "Công cụ NAS", icon: "key", title: "Khách WebDAV / FTP (Mã QR)", sub: "Cấp tài khoản tạm thời kèm mã QR quét nhanh", kw: "khach guest ftp webdav qr" },
    { id: "failedUploads", group: "Công cụ NAS", icon: "warning", title: "Tệp Tải Lỗi", sub: "Kiểm tra & thử tải lại các tệp bị gián đoạn", kw: "tep tai loi failed retry" },
    { id: "performance", group: "Công cụ NAS", icon: "rocket-launch", title: "Hiệu năng & Tuyến mạng", sub: "Đo tốc độ đọc/ghi NAS và chẩn đoán LAN/VPN", kw: "hieu nang mang toc do speedtest ping" },
    { id: "smartDetails", group: "Công cụ NAS", icon: "disc", title: "Hồ sơ Ổ đĩa & S.M.A.R.T", sub: "Xem nhiệt độ, giờ chạy và sức khỏe ổ cứng", kw: "o cung dia smart nhiet do hdd" },
    { id: "procCpu", group: "Công cụ NAS", icon: "chart-bar", title: "Tiến trình CPU / RAM", sub: "Xem các tiến trình đang tiêu thụ tài nguyên", kw: "tien trinh cpu ram process kill" },
    // Điều hướng nhanh
    { id: "view:dashboard", group: "Điều hướng", icon: "house", title: "Mở Trang chủ Giám sát", sub: "Biểu đồ nhiệt độ, quạt và treemap lưu trữ", kw: "trang chu dashboard giam sat quat" },
    { id: "view:files", group: "Điều hướng", icon: "folder", title: "Mở Quản lý Tệp", sub: "Duyệt thư mục, tải lên và chia sẻ QR", kw: "quan ly tep files thu muc" },
    { id: "view:system", group: "Điều hướng", icon: "gear", title: "Mở Hệ thống & Uptime", sub: "Trạng thái dịch vụ, Thumbnail và Cảnh báo", kw: "he thong system uptime canh bao" },
    { id: "photos", group: "Điều hướng", icon: "image", title: "Ảnh Mới Nhất", sub: "Xem nhanh ảnh vừa đồng bộ lên NAS", kw: "anh moi photos" },
    { id: "videos", group: "Điều hướng", icon: "video", title: "Video Gần Đây", sub: "Xem danh sách video mới trên NAS", kw: "video moi gan day" },
    { id: "trash", group: "Điều hướng", icon: "trash", title: "Thùng Rác NAS", sub: "Khôi phục hoặc dọn dẹp tệp đã xóa", kw: "thung rac trash xoa" }
  ];

  var dispatchCb = null;
  var filtered = [];
  var activeIdx = 0;

  function normVi(str) {
    return String(str || "")
      .toLowerCase()
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/đ/g, "d")
      .trim();
  }

  function renderList(query) {
    var listEl = document.getElementById("u046List");
    if (!listEl) return;
    var q = normVi(query);

    filtered = COMMANDS.filter(function (c) {
      if (!q) return true;
      var hay = normVi(c.title + " " + c.sub + " " + c.kw);
      var tokens = q.split(/\s+/);
      return tokens.every(function (tk) { return hay.indexOf(tk) >= 0; });
    });

    if (activeIdx >= filtered.length) activeIdx = 0;
    if (!filtered.length) {
      listEl.innerHTML = '<div class="u046-empty">Không tìm thấy công cụ khớp “' + String(query || "").replace(/</g, "&lt;") + '”</div>';
      return;
    }

    var html = "";
    var lastGroup = "";
    filtered.forEach(function (cmd, idx) {
      if (cmd.group !== lastGroup) {
        lastGroup = cmd.group;
        html += '<div class="u046-group">' + cmd.group + '</div>';
      }
      html += '<button type="button" class="u046-item' + (idx === activeIdx ? ' is-active' : '') + '" data-u046-idx="' + idx + '">' +
        '<span class="u046-ico" aria-hidden="true">' + window.phosphorSvg(cmd.icon, 'style="width:20px;height:20px;"') + '</span>' +
        '<span class="u046-txt">' +
          '<div class="u046-title">' + cmd.title + '</div>' +
          '<div class="u046-sub">' + cmd.sub + '</div>' +
        '</span>' +
        '<span class="u046-enter" aria-hidden="true">' + window.phosphorSvg('arrow-bend-down-left') + '</span>' +
      '</button>';
    });
    listEl.innerHTML = html;

    var activeNode = listEl.querySelector(".u046-item.is-active");
    if (activeNode && activeNode.scrollIntoView) {
      activeNode.scrollIntoView({ block: "nearest" });
    }
  }

  function executeCommand(idx) {
    var cmd = filtered[idx];
    if (!cmd) return;
    closePalette();
    // Close toolbox sheet if it was open underneath
    var tb = document.getElementById("toolboxModal");
    if (tb && !tb.classList.contains("hidden")) tb.classList.add("hidden");

    if (cmd.id.indexOf("view:") === 0) {
      var targetView = cmd.id.slice(5);
      setTimeout(function () {
        if (window.NasUI && typeof window.NasUI.setView === "function") {
          window.NasUI.setView(targetView);
        }
      }, 30);
      return;
    }
    if (typeof dispatchCb === "function") {
      var actionId = cmd.id;
      setTimeout(function () {
        dispatchCb(actionId);
      }, 30);
    }
  }

  function openPalette() {
    var modal = document.getElementById("commandPaletteModal");
    var inp = document.getElementById("u046Input");
    if (!modal || !inp) return;
    if (window.NasSearchAutocomplete) window.NasSearchAutocomplete.closeAll();
    activeIdx = 0;
    inp.value = "";
    renderList("");
    modal.classList.remove("hidden");
    requestAnimationFrame(function () {
      requestAnimationFrame(function () {
        if (!modal.classList.contains("hidden")) {
          inp.focus({ preventScroll: true });
        }
      });
    });
  }

  function closePalette() {
    var modal = document.getElementById("commandPaletteModal");
    if (modal) modal.classList.add("hidden");
  }

  function init() {
    var modal = document.getElementById("commandPaletteModal");
    var inp = document.getElementById("u046Input");
    var listEl = document.getElementById("u046List");
    var closeBtn = document.getElementById("u046CloseBtn");
    if (!modal || !inp || !listEl) return;

    if (closeBtn) closeBtn.addEventListener("click", closePalette);
    modal.addEventListener("click", function (e) {
      if (e.target === modal) closePalette();
    });

    inp.addEventListener("input", function () {
      activeIdx = 0;
      renderList(inp.value);
    });

    modal.addEventListener("keydown", function (e) {
      if (e.target === closeBtn) return;
      if (e.key === "ArrowDown") {
        e.preventDefault();
        if (filtered.length) {
          activeIdx = (activeIdx + 1) % filtered.length;
          renderList(inp.value);
        }
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        if (filtered.length) {
          activeIdx = (activeIdx - 1 + filtered.length) % filtered.length;
          renderList(inp.value);
        }
      } else if (e.key === "Enter" && !e.target.closest("[data-u046-idx]")) {
        e.preventDefault();
        e.stopPropagation();
        executeCommand(activeIdx);
      }
    });

    listEl.addEventListener("click", function (e) {
      var item = e.target && e.target.closest ? e.target.closest("[data-u046-idx]") : null;
      if (!item) return;
      executeCommand(Number(item.getAttribute("data-u046-idx")));
    });

    // Global Ctrl+K / Cmd+K shortcut + clicking the .u429-kbd pill or [data-open-palette]
    window.addEventListener("keydown", function (e) {
      if ((e.ctrlKey || e.metaKey) && String(e.key || "").toLowerCase() === "k") {
        e.preventDefault();
        e.stopImmediatePropagation();
        if (modal.classList.contains("hidden")) openPalette();
        else closePalette();
      }
    }, true);

    document.addEventListener("click", function (e) {
      var trigger = e.target && e.target.closest ? e.target.closest(".u429-kbd, [data-open-palette]") : null;
      if (trigger) {
        e.preventDefault();
        e.stopPropagation();
        openPalette();
      }
    });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }

  window.NasCommandPalette046 = {
    open: openPalette,
    close: closePalette,
    onSelect: function (cb) { dispatchCb = cb; }
  };
})();
