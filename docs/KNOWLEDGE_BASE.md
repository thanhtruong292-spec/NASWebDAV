# KNOWLEDGE_BASE — Dự án NASWebDAV (phối hợp multi-agent)

File này là cơ sở tri thức chung giữa hai agent làm việc cùng lúc trên kho NASWebDAV (`E:\Android\NASWebDAV`). Mục đích: tránh dẫm lên chân nhau, tránh viết lại code đã sửa, thống nhất về lỗi đã phát hiện và tính năng đã hoàn thành.

**Lưu ý:** File này được lưu trong thư mục tạm của session hiện tại. Bạn cần tự sao chép vào kho NASWebDAV (ví dụ `backend/docs/KNOWLEDGE_BASE.md` hoặc root `KNOWLEDGE_BASE.md`) để cả hai agent có thể tham chiếu.

---

## 1. Thông tin dự án

| Mục | Chi tiết |
|-----|----------|
| Đường dẫn kho | `E:\Android\NASWebDAV` |
| Hai crate Rust | `backend/rust_modules/nas_hasher`, `backend/rust_modules/nas_indexer` |
| Python bridge | `backend/rust_bridge.py` (ctypes.CDLL, fallback tự động sang Python nếu Rust không có) |
| Ngôn ngữ báo/documentation | Tiếng Việt (được ưu tiên trong việc trao đổi nội bộ) |

### Chức năng chính của từng crate

- **nas_hasher:** băm SHA256/MD5, tìm trùng lặp, parse header MP4/MKV/FLV, tạo thumbnail, đọc EXIF, nén/giải nén ZIP/TAR, sao chép USB zero-copy, merge TS.
- **nas_indexer:** truy vấn index SQLite, tìm kiếm FTS5 trigram, thống kê lưu trữ, smart organize theo YYYY/MM, photo tags, xóa dấu tiếng Việt.

---

## 2. Các lỗi đã phát hiện và Patch đã viết (tất cả chưa áp dụng vào kho)

| # | Mã patch | File liên quan | Mức độ | Tóm tắt lỗi |
|---|----------|----------------|--------|-------------|
| 1 | `PATCH_1` | `backend/rust_modules/nas_hasher/src/lib.rs` | 🔴 Cao | Vòng lặp ghi byte thủ công trong SHA256/MD5 có nguy cơ ghi vượt buffer (OOB). Thay bằng `std::ptr::copy_nonoverlapping`. |
| 2 | `PATCH_2` | `backend/rust_bridge.py` | 🔴 Cao | `_init_rust_bridge()` đặt `_RUST_CHECKED = True` trong lock nhưng đoạn tìm nạp/load thư viện nằm ngoài lock → race condition khi nhiều luồng khởi động đồng thời. |
| 3 | `PATCH_3` | `backend/rust_modules/nas_indexer/src/main.rs` | 🟡 Trung bình | `&meta_json[..meta_json.len() - 1]` có thể underflow/panic nếu `meta_json` rỗng. Thay bằng `strip_suffix('}').unwrap_or(&meta_json)`. |
| 4 | `PATCH_4` | 2 crate (`Cargo.toml`) | 🟡 Trung bình | Thiếu `Cargo.lock` → build không tái lập trên máy khác/GitHub Actions. Cần `cargo generate-lockfile` và commit. |

**Nội dung chi tiết từng patch đã được ghi vào các file `PATCH_*.md` và `REPORT_PRODUCTION_READINESS_VI.md` trong thư mục tạm.**

---

## 3. Quy ước làm việc chung (để tránh xung đột)

### 3.1 Nhiệm vụ phân công (đề xuất)

- **Agent A (Claude/Fable 5):** Đã review toàn bộ mã Rust, viết 4 patch sửa lỗi, viết báo cáo độ hoàn thiện. Có thể tiếp tục viết patch chi tiết, tạo tài liệu dự án (`.gitignore`, `README.md`, `CONTRIBUTING.md`), và cấu hình GitHub Actions CI.
- **Agent B (Codex):** Có thể tham gia build Rust trên NAS Linux RK3328, chạy test Python, commit/push lên GitHub, cấu hình branch protection, hoặc phát triển tính năng mới trên top của các patch đã viết.

*Cả hai agent cần đồng ý và cập nhật bảng này vào file KNOWLEDGE_BASE trước khi bắt đầu công việc mới.*

### 3.2 Quy tắc tránh xung đột

1. **Không sửa cùng một hàm/khối code đồng thời.** Trước khi bắt đầu sửa một file, hãy kiểm tra file KNOWLEDGE_BASE để xem agent khác đã đăng ký chưa.
2. **Đăng ký nhiệm vụ:** Khi bắt đầu làm một việc, ghi vào mục "Đang thực hiện" bên dưới với tên agent và thời gian.
3. **Commit message theo mẫu:** `feat: <mô tả>` hoặc `fix: <mô tả> [PATCH_X]` để dễ dàng theo dõi nguồn gốc sửa lỗi.
4. **Nhánh làm việc:** Mỗi agent dùng nhánh riêng, ví dụ `feature/claude-sua-loi-rust` và `feature/codex-build-test`. Không push trực tiếp lên `main`; hãy tạo Pull Request vào `develop` rồi merge vào `main` sau khi review.
5. **Không xóa patch của agent khác:** Nếu cần thay đổi code đã được agent khác sửa, hãy thảo luận trước trong comment của Pull Request hoặc cập nhật KNOWLEDGE_BASE.

---

## 4. Đăng ký nhiệm vụ (điền khi bắt đầu)

| Nhiệm vụ | Agent | Trạng thái | Thời gian bắt đầu | Ghi chú |
|----------|-------|------------|-------------------|---------|
| Review mã Rust & viết 4 patch | Claude/Fable 5 | Hoàn thành | 2026-11-21 | Các file patch đã tạo trong thư mục tạm |
| Áp dụng Patch 1–4 vào kho NASWebDAV | Chưa xác định | Chưa làm | — | Cần làm trước khi build/test |
| Build Rust trên NAS Linux RK3328 | Chưa xác định | Chưa làm | — | `cargo build --release` cả 2 crate |
| Chạy test Python trên NAS | Chưa xác định | Chưa làm | — | `pytest tests/...` |
| Tạo `.gitignore`, `README.md`, `CONTRIBUTING.md` | Chưa xác định | Chưa làm | — | Có thể Claude hỗ trợ viết |
| Cấu hình GitHub Actions CI | Chưa xác định | Chưa làm | — | `.github/workflows/ci.yml` |
| Cấu hình branch protection `main` | Chưa xác định | Chưa làm | — | Yêu cầu PR, approval, status check |
| Push repo lên GitHub & chia sẻ URL | Chưa xác định | Chưa làm | — | Để multi-agent khác tham gia |

---

## 5. Checklist trước khi đưa vào production

- [ ] Patch 1 áp dụng vào `nas_hasher/src/lib.rs` (sửa OOB SHA256/MD5)
- [ ] Patch 2 áp dụng vào `rust_bridge.py` (sửa race condition)
- [ ] Patch 3 áp dụng vào `nas_indexer/src/main.rs` (sửa slice panic)
- [ ] Patch 4: sinh `Cargo.lock` cho 2 crate và commit
- [ ] Build Rust thành công trên NAS Linux RK3328 (sinh ra `.so` và binary)
- [ ] Chạy toàn bộ test Python, không bị skip do thiếu binary
- [ ] Xác nhận parity 100% với Python ground-truth (SHA256, MD5, search, storage, aHash, EXIF, archive...)
- [ ] Commit toàn bộ thay đổi và push lên GitHub
- [ ] Tạo Pull Request vào `develop`, review, rồi merge vào `main`

---

## 6. Liên kết tài liệu tham khảo (trong kho NASWebDAV)

- `backend/rust_modules/nas_hasher/src/lib.rs` — mã C-API băm và xử lý file đa phương tiện
- `backend/rust_modules/nas_indexer/src/main.rs` — mã indexer SQLite/FTS5
- `backend/rust_bridge.py` — nối Rust với Python qua ctypes
- `tests/test_rust_hasher_bridge.py`, `test_rust_indexer_bridge.py`, `test_image_ahash_rust.py`, `test_archive_worker_rust.py`, `test_image_exif_rust.py` — test Python
- `review_rust_modules.md` — báo review bên ngoài (2026-11-19), phân loại 🔴/🟡/🟢/✅

---

## 7. Cách cập nhật file này

Mỗi khi hoàn thành một mục trong bảng "Đăng ký nhiệm vụ" hoặc phát hiện lỗi/tính năng mới, agent thực hiện hãy:
1. Cập nhật trạng thái trong bảng trên.
2. Thêm ghi chú ngắn vào mục "Cập nhật gần nhất" nếu cần.
3. Commit file `KNOWLEDGE_BASE.md` cùng với code thay đổi.

---

**Cập nhật gần nhất:** 2026-12-02 — Bổ sung quy tắc bắt buộc từ sự cố mất Tailscale ngày `01/12/2026`: (1) CẤM chạy `cargo build` đa luồng hoặc lưu build trên eMMC `/` (7 GB) / `/tmp` RAM của NAS; (2) Cross-compile `.so` cho NAS bắt buộc khóa ABI `glibc 2.24` (Debian 9 Stretch) và kiểm tra `ctypes.CDLL` trước khi cài đặt để tránh lỗi `undefined symbol: fstat64`; (3) Giữ nguyên luật `lan-gw-upnp-reply` và ưu tiên `Nice=-5` / `OOMScoreAdjust=-500` cho `tailscaled.service` (chi tiết trong `AGENTS.md` §2 và `KNOWBASE.md`).
