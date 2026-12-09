# NASWebDAV · Bàn giao

Cập nhật 2026-12-07 trên nhánh `codex-wip-20261114`. Đọc cùng `AGENTS.md`. Checkout dùng chung với agent khác. Đối chiếu diff và [hộp thư phối hợp](.collaboration/codex-to-antigravity.md) trước khi sửa tệp chung.

## WebView và bằng chứng

| Phạm vi | Hành vi và kiểm tra |
| --- | --- |
| #403, #407 | Form đăng nhập và nút vân tay dùng callback Android. Đã mở trên Galaxy S21 Ultra. Chrome 320 px đã kiểm tra hai giao diện màu, bàn phím, giảm chuyển động và trạng thái đăng nhập giả lập. Chưa xác nhận quét vân tay thật. |
| #426, #420, #438 | Cuộn số khi mở màn hoặc khi dữ liệu đến, chuyển động thẻ và phản hồi nút sau khi nhả. Chrome 390 px kiểm tra cập nhật xen giữa và giảm chuyển động. Galaxy đã quan sát hiệu ứng số CPU, thẻ Ứng dụng và nút đổi chế độ xem. |
| #415 và phân trang | Breadcrumb có Home, bỏ nút Back bên trái và bỏ viền khung. Giới hạn 300 là kích thước trang. Galaxy thử thư mục NAS 1.174 mục, trang 2 và bộ lọc tìm được mục ngoài 300 kết quả đầu. Fixture Chrome 650 mục đã đạt. |
| #472 dashboard | Độ rộng theo số tệp từng loại từ catalogue, giữ dung lượng nhóm, tóm tắt quét và danh sách tệp lớn. Galaxy kiểm tra snapshot đang cập nhật với 469.179 tệp, trong đó 421.711 ảnh (89,88%) và 47.217 video (10,06%). Chrome kiểm tra tệp 0 B, dữ liệu rỗng và giảm chuyển động. |
| #080, #277 | Màn Đồng bộ NAS và Hiệu năng & Mạng mở được trên Galaxy. Chưa truyền tệp sao lưu hay chạy benchmark thật. |
| #408 | Menu tài khoản dùng dữ liệu thật, avatar thu gọn. Galaxy kiểm tra Back, Giới thiệu và Cài đặt Android. Chưa đăng xuất thật. |
| #436 | Xác nhận xóa một tệp, thư mục hoặc nhiều mục. Biểu tượng và tiêu đề căn giữa. Galaxy kiểm tra Hủy giữ lựa chọn và hiệu ứng nắp thùng rác/tờ giấy với bridge giả lập. Chrome kiểm tra 320 px, hai giao diện màu, Escape và giảm chuyển động. Chưa gửi lệnh xóa đến NAS. |
| Hộp thoại phản hồi | Thành công, Cảnh báo và Lỗi dùng bố cục #436. Thông tin thường vẫn hiện ngắn ở cuối màn hình. Galaxy kiểm tra ba tình huống sao chép giả lập, Đóng, Escape và Android Back. Chưa xác nhận focus trở về nút mở khi dùng Android Back. |
| #032 | Hộp tải lên dùng trình chọn nhiều tệp của Android, trạng thái và tiến độ từng tệp từ WebDAV, bỏ qua trùng tên, và đặt nút Thử lại ở mép phải. Galaxy đã kiểm tra mở/hủy trình chọn và đóng bằng Back. Các hàng tiến độ/thành công/thử lại trên Galaxy dùng fixture. Chưa thử PUT hoặc retry thật đến NAS. Kéo thả Android chưa được tích hợp. |

APK kiểm thử mới nhất đã cài qua ADB là `NASWebDAV-upload-032-aligned-uicheck.apk` (package `com.nas.naswebdav.uicheck`). Galaxy S21 Ultra xác nhận nút Thử lại cách mép phải hàng 12 CSS px với dữ liệu giả lập. Trình chọn tệp Android, thao tác hủy chọn và Android Back đều đạt. Ảnh `galaxy-upload-retry-proof.png` và APK nằm trong thư mục build cục bộ `%LOCALAPPDATA%/NASWebDAV-build-20261125-173837`. Lượt pytest sau chỉnh sửa đạt 341, bỏ qua 7, một cảnh báo SQLite. Chưa thử tải hoặc tải lại tệp lên NAS.

## Phối hợp và việc còn mở

- Autocomplete #429 đang có trên checkout chung. MSG-0025/0026 ghi nhận build thành công và còn kiểm tra bố cục hẹp, bàn phím và thiết bị. Compose toast là WIP riêng của agent khác.
- WebView dùng `syncDialogs`, `closeTopModal`, bridge `onModalVisibilityChanged` và Compose `BackHandler`. Còn kiểm tra TalkBack, pinch zoom, Back trong Hộp công cụ và focus của hộp thoại lồng trên bản mới.
- `FileMutationSync` và `OfflineSyncWorker` chuẩn hóa root, cô lập replay theo account/root và báo catalogue sau PUT. Catalogue NAS `file_index` dùng chung cho danh sách, số lượng, tìm kiếm và quét trùng. Snapshot catalogue và lease theo FD bảo vệ bước xác minh trước xóa. Lượt quét/dọn hai APK thực và runtime ARM64 vẫn cần xác nhận riêng.
- AutoBackup vẫn khóa. Giữ phạm vi fixture cho kiểm thử ghi, giữ WIP của agent khác, và tránh triển khai hoặc restart NAS khi chưa có chỉ đạo riêng. NAS chạy Python 3.5.3 và Flask 1.1.4.

## Lệnh kiểm tra

- WebView chạy `node --check app/src/main/assets/html5/app.js` và kiểm tra bố cục 320 px.
- Android chạy `:app:assembleDebug` với JDK 21. Dùng bản build local hoặc `pushd` qua cmd trên UNC và cache Gradle riêng khi cần.
- Backend chạy `python -m pytest tests/ -v -rs`. Chỉ định `NAS_DUPLICATE_TEST_BINARY` nếu muốn chạy ca tích hợp Rust với binary tương ứng.

## Bàn giao giao diện thông báo, tìm kiếm và nhật ký — 26/11/2026

- Ba mẫu người dùng cung cấp là Toast notifications #435, Search autocomplete #429 và Notification bell dropdown #074. Yêu cầu cho #429 áp dụng trên tất cả các ô tìm kiếm và bỏ viền vuông bên trong. Khi nhiều agent cùng thiết kế trên checkout này, phối hợp phạm vi trước khi chỉnh phần giao nhau. Người dùng yêu cầu cài APK qua ADB, thử thao tác thực và chụp màn hình.
- Nhật ký hệ thống tập trung ở nút chuông trên thanh đầu trang. Các điểm vào nhật ký mở cùng một bảng. Bảng sử dụng dữ liệu NAS thật và giữ các thao tác lọc mức độ, làm mới, chia sẻ crash log và xóa nhật ký.
- Bảng gọn mở bằng dialog, làm mờ nền 5 px và phủ lớp tối. Chạm ngoài để đóng, thao tác không xuyên xuống màn hình dưới. Nút Toàn màn hình và Thu nhỏ đổi kích thước cùng một bảng, giữ bộ lọc và vị trí đọc. Back hoặc Escape thu nhỏ trước rồi đóng. Nút đóng hoạt động trực tiếp ở cả hai chế độ.
- Chuông và tài khoản dùng chung đường kính hiển thị 34 CSS px và vùng chạm 42 CSS px. Thanh điều hướng ứng dụng Android ẩn khi mở nhật ký và trở lại khi đóng. Bridge riêng onSystemLogVisibilityChanged truyền trạng thái cho cả năm tab. Trên WebView của máy thử, đơn vị chiều cao vh/dvh từng trả về 0, nên bảng dùng visualViewport.height với innerHeight dự phòng.
- Mã WebView nằm trong app/src/main/assets/html5 tại index.html, account-408.css, system-logs-074.css, system-logs-074.js và app.js. Phần Android nằm trong NasHtmlDashboard.kt và NasNavGraph.kt. [Đặc tả #074](.specify/specs/html5-system-logs-074.md) và [kế hoạch](.specify/plans/html5-system-logs-074.md).
- Đã cài đè APK debug 1.3.216 (bb7c866 · 261126.0058) qua ADB trên Galaxy S21 Ultra SM-G998U1. Đo được hai vòng tròn cùng kích thước và cùng tâm theo chiều dọc. Bảng mở rộng đủ 384 × 811,2 CSS px. Đã thử chạm ngoài, nút đóng, hai lần Back và mở lại. Với 90 mục tạm trong WebView, lọc còn 30 cảnh báo và giữ đúng dòng đang đọc khi đổi kích thước. Dữ liệu thử chỉ tồn tại trong giao diện.
- Chrome đã kiểm tra ba khung 320×568, 768×1024 và 812×375, gồm Tab, Escape, bộ lọc và toast làm mới. Gradle assembleDebug và testDebugUnitTest thành công, 187 test Android đạt. Python có 341 test đạt, 7 bỏ qua, cả 8 test audit đạt. Các kết quả tương tác ở lượt này áp dụng cho bảng nhật ký. TalkBack và pinch zoom vẫn chưa được xác minh trong lượt này.
- Ảnh thiết bị: [chuông cạnh tài khoản](artifacts/device/naswebdav-system-logs-controls.png), [bảng gọn và nền mờ](artifacts/device/naswebdav-system-logs-focused.png), [toàn màn hình](artifacts/device/naswebdav-system-logs-fullscreen.png).

## Bàn giao nâng cấp toàn diện Lucian UX/UI Nhóm 1, 2 & 3 — 26–27/11/2026

- **Nhóm 1 (Tác động cao hằng ngày)**:
  - `#013` Stretchy switch (`switch-013.css`): Đồng bộ toàn bộ 11 công tắc Bật/Tắt (`role="switch"`) giữ nguyên `id` và sự kiện `change`.
  - `#039` Sliding pill tabs & `#047` Period segmented control (`tabs-039.css`, `tabs-039.js`): Nền viên thuốc trượt đàn hồi tự động trên cả tab tĩnh lẫn modal động (`GIÁM SÁT`, `1h/6h/24h`, `Auto Backup`, `S.M.A.R.T`, `Livestream`, `Lịch ngủ`, `Quét trùng`).
  - `#178` Bulk selection dock (`bulk-dock-178.css`, `bulk-dock-178.js`): Thanh thao tác hàng loạt kính nổi căn giữa, badge nảy số và vừa gọn khung `320px`.
  - `#308` Grid-to-list morph & `#258` Blur-up photo loading (`files-motion-308.css`, `files-motion-308.js`): Chuyển chế độ xem FLIP giới hạn 24 mục trong viewport và ảnh thumbnail mờ-sang-nét.
  - `#088` Empty folder & `#092` Empty search (`empty-state-088.css`, `app.js`): Minh họa thư mục trống + chip nới lỏng nhanh từng bộ lọc.
  - `#085` Pull to refresh & `#043` Stretching pagination (`pull-refresh-085.*`, `pagination-043.*`): Kéo làm mới ở Dashboard/Files (bổ sung `refreshDashboard()` trong `NasHtmlDashboard.kt`) và chấm phân trang co giãn.
- **Nhóm 2 (Điều khiển phần cứng, chia sẻ QR & an toàn thao tác)**:
  - `#017` Tilting value bubble slider (`slider-017.css`, `slider-017.js`): Bong bóng nhiệt độ quạt `#fanOnSlider` / `#fanOffSlider` nghiêng theo vận tốc kéo.
  - `#018` Rolling quantity stepper (`stepper-018.css`, `stepper-018.js`): 3 bộ đếm cộng/trừ cuộn số mượt cho ngưỡng Cảnh báo thông minh (`HDD °C`, `CPU %`, `Ổ đĩa %`).
  - `#254` Share dialog + `#478` SVG QR offline + `#008` Copy-to-check (`share-qr-254.css`, `share-qr-254.js`, `NasHtmlDashboard.kt`): Hộp chia sẻ `#shareModal` chọn hạn `1h/6h/24h/7 ngày`, tạo mã QR `<svg>` chuẩn ISO/IEC 18004 chạy 100% offline cho cả liên kết tệp và tài khoản FTP Khách, kèm nút sao chép biến thành `✓ Đã chép`.
  - `#336` Bottom sheet 3 nấc (`bottom-sheet-336.css`, `bottom-sheet-336.js`): Nâng cấp `#fileActionModal` và `#toolboxModal` hỗ trợ `peek / half / full` và kéo vuốt đóng.
  - `#459` Dynamic Island (`dynamic-island-459.css`, `dynamic-island-459.js`): Mặc định thu gọn `#bgTasksCard` thành viên thuốc động kèm sóng equalizer & vòng tiến độ, chạm để bung chi tiết.
  - `#003` Hold to confirm (`hold-confirm-003.css`, `hold-confirm-003.js`): Bảo vệ nhấn-giữ `1.1–1.2s` chống bấm nhầm trên nút *Xóa vĩnh viễn*, *Tự động dọn toàn bộ* (`index.html`) và *Khởi động lại NAS* (`login.html`).
- **Nhóm 3 (Quản trị chuyên sâu)**:
  - `#152` Drill-down treemap (`treemap-152.css`, `treemap-152.js`, `NasHtmlDashboard.kt`): Bản đồ ô dung lượng dưới `#472` hỗ trợ soi sâu thư mục qua WebDAV (`fetchTreemapFolder` / `openTreemapFolder`) và chế độ phân loại tệp.
  - `#060` Day–night compare slider (`compare-060.css`, `compare-060.js`): Thanh trượt đối chiếu trực tiếp ảnh gốc A và bản sao B ngay trong `#dupPreviewModal`.
  - `#238` Status uptime bars & `#198` Network path diagnosis (`status-net-238.css`, `status-net-238.js`): Bảng 24 vạch uptime dịch vụ ở tab `HỆ THỐNG` và sơ đồ chẩn đoán 3 chặng `Điện thoại → LAN/Tailscale → NAS` ở cả `HỆ THỐNG` lẫn `HIỆU NĂNG & MẠNG`.
  - `#046` Command palette (`command-palette-046.css`, `command-palette-046.js`): Tìm nhanh không dấu toàn bộ công cụ & màn hình qua `Ctrl+K`, huy hiệu `Ctrl K` hoặc nút `⌘ Tìm nhanh` trong Hộp công cụ.
- **Sửa lỗi build & unit test Android**:
  - Lưu trữ dự phòng và dọn 26 tệp Compose cũ đã xóa từ commit `74d844f` bị sót untracked gây xung đột overload với `ToolboxBottomSheets.kt` (giữ nguyên `NasToastHost.kt`).
  - Sửa `GlobalUiViewModel.undoToast` đánh dấu `undone = true`, xóa `undo = null` và cấp ID tuần tự qua `AtomicLong` để khớp hợp đồng `GlobalUiToastTest`.
  - Ảnh bằng chứng trình duyệt (`390×844` & `320×568`, 0 lỗi console): lưu tại `artifacts/ui-audit-20261126/`.

## Hậu kiểm Sự cố Mất kết nối Tailscale & Quy tắc Bắt buộc cho Codex — 01–02/12/2026

### 1. Nguyên nhân gốc rễ sự cố ngày 01/12/2026 (`14:52` → `23:15`)
- **Quá tải RAM/ZRAM & đầy eMMC khi build Rust trên NAS**: Lúc `14:31`, phiên Codex tạo `/root/naswebdav-build-20261201.PrXN4F` chạy `cargo build` đa luồng trực tiếp trên eMMC `/` (7 GB). Tới bước link cuối (`14:51–14:52`), `rustc`/`ld` vắt kiệt `978 MB` RAM + `zram1`, đóng băng userland suốt **12 phút**, làm `tailscaled` đứt kết nối điều khiển (`control: map response long-poll timed out!`) và để sót **`814 MB`** rác làm đầy `/` lên **`85%`** (cùng `34 MB` `/tmp/test_export.tsv` trên RAM).
- **Lỗi ABI `glibc` khi cross-compile**: Bản `libnas_hasher_core.so` do Codex cross-compile sau đó dùng `glibc >= 2.33`, gây lỗi `OSError: undefined symbol: fstat64` khi nạp `ctypes.CDLL` trên Debian 9 Stretch (`glibc 2.24`).
- **Double-NAT + UFW chặn phản hồi UPnP**: NAS (`192.168.100.254`) nằm sau 2 lớp NAT (`192.168.1.0/24` → Router ZTE `WAN 192.168.1.253` / `LAN 192.168.100.1`). Khi đường quốc tế đi trạm `derp-3` (Singapore) chập chờn, `ufw` trên NAS lại đánh rớt toàn bộ gói UDP unicast phản hồi UPnP từ `192.168.100.1` (`[UFW BLOCK]` mỗi 20 giây), khiến máy tính ở lớp `192.168.1.x` không thể nối thẳng vào NAS.

### 2. Biện pháp đã áp dụng trên NAS & Quy tắc CẤM TÁI PHẠM cho Codex
1. **CẤM build Rust trên `/` (eMMC) hoặc `/tmp` (RAM)**; **CẤM chạy `cargo build` không giới hạn luồng trên NAS**.
   - Ưu tiên cross-compile nhắm đúng **`aarch64-unknown-linux-gnu.2.24`** (`glibc 2.24`) và **bắt buộc thử `ctypes.CDLL` trong `/tmp`** trên NAS trước khi thay thế `/opt/nas_hasher/libnas_hasher_core.so`.
   - Nếu buộc phải biên dịch trên NAS: đặt `CARGO_TARGET_DIR` trên HDD (`/srv/dev-disk-by-label-data/.nas_build_tmp`), ép `CARGO_BUILD_JOBS=1`, chạy với `nice -n 19 ionice -c 3`, và luôn có `trap` xóa sạch thư mục tạm ngay khi kết thúc.
2. **Bảo vệ Tailscale & UPnP**:
   - Đã thêm luật bền vững `lan-gw-upnp-reply` trong `ufw-before-input` & `/etc/iptables/rules.v4` (`-i eth0 -s 192.168.100.1/32 -d 192.168.100.254/32 -p udp --dport 32768:65535 -j ACCEPT`) — chấm dứt 100% spam `[UFW BLOCK]`.
   - Đã thêm `/etc/systemd/system/tailscaled.service.d/10-nas-priority.conf` (`Nice=-5`, `OOMScoreAdjust=-500`, `IOSchedulingPriority=2`). **CẤM gỡ bỏ hai cấu hình này.**
3. **Đồng bộ nguồn (`3/3` tệp backend khớp MD5)**:
   - Commit `34e5c45` đã hợp nhất đầy đủ Rust `nas_indexer` 2-worker RPC, `nas_hasher` `advise_consumed`, bảo mật API/firewall và bản vá Android (`SmartNetworkManager` probe 1 lượt không gửi `Authorization` rõ). Luôn đối khớp MD5 giữa `D:\Android\NASWebDAV\backend\` và `/opt/` trước khi đóng phiên.

## Rà soát đường xử lý Python và Rust — 02/12/2026

| Luồng | Kết quả rà soát |
| --- | --- |
| Catalogue, tìm kiếm, danh sách tệp | Rust quét và cập nhật catalogue, truy vấn SQLite/FTS và xuất fast index. Lệnh `stream` và `verify` dùng chung bộ xuất Rust với một snapshot SQLite. Lệnh `stream` ghi JSON qua bộ đệm 64 KiB. |
| Quét trùng | Rust tạo manifest, quét ứng viên và băm ba tầng. Hai bước tạo manifest và trao đổi cache chạy theo từng dòng trong tiến trình riêng. Binary cũ dùng Python streaming. Manifest truy vấn phạm vi theo khoảng khóa `path`. Tệp tạm ưu tiên cùng ổ dữ liệu, với thư mục tạm hệ thống dự phòng khi vị trí đó không ghi được. |
| Ảnh, video, tải lên, USB và archive | Rust đã xử lý thumbnail ảnh, aHash, EXIF, probe header, SHA-256 tải tiếp, sao chép USB và ZIP/TAR. FFmpeg vẫn thực hiện giải mã video và remux. Nginx truyền trực tiếp media/thumbnail khi cấu hình X-Accel khả dụng. |
| Dashboard và giám sát | Rust lấy snapshot hệ thống, phân tích SMART, ghi batch telemetry và tổng hợp dung lượng. Cache miss của dashboard OMV vẫn phụ thuộc thời gian chạy `omv-rpc`. |
| Điều phối và tác vụ ngoài NAS | Flask kiểm tra quyền, điều phối lease và xác nhận catalogue trước dọn tệp trùng. Indexer dùng bộ phân giải thư mục của catalogue để xác thực đường dẫn trong manifest. Worker PC thực hiện tác vụ qua WebDAV nên cần đo riêng thời gian mạng, đọc đĩa và băm trước khi đổi ngôn ngữ. |

Khi đo trên RK3328, tách thời gian chuẩn bị manifest, quét metadata, băm, nhập cache và chờ khóa SQLite. So sánh lần quét nguội với lần dùng cache, đồng thời theo dõi RSS của cả Flask và tiến trình Rust. Kết quả trên máy phát triển chỉ đánh giá đường xử lý đã đổi.

Benchmark cục bộ dùng SQLite WAL với 469.179 dòng hash và tệp TSV khoảng 82 MiB. Trung vị ba lần đo cho mỗi đường, xuất cache giảm từ 3,87 xuống 1,33 giây và từ 261 xuống 6 MiB RAM đỉnh. Nhập cache giảm từ 19,93 xuống 10,82 giây và từ 356 xuống 6 MiB RAM đỉnh. Cả hai đường xử lý đủ số dòng. Đây là phép đo từng bước chuyển cache trên Windows, chưa bao gồm băm tệp hoặc I/O HDD trên NAS.

Pytest với hai binary Windows mới đạt 356 ca, bỏ qua 6 ca phụ thuộc nền tảng, và cả 8 ca audit đều đạt. Hai crate Rust đạt 34 ca. Cross-build cả hai binary và hai thư viện ARM64 với target glibc 2.24. Kiểm tra ELF cho thấy cả bốn tệp chỉ yêu cầu đến GLIBC_2.18. Chưa chạy các tệp này trên NAS, thử `ctypes.CDLL` trên Debian 9 hoặc đồng bộ bản sửa lên `/opt/`.

### Rà soát tiếp luồng quét trùng

- `nas_indexer duplicate-manifest` đọc đúng generation và revision trong một snapshot SQLite, xác thực thư mục cha và ghi JSONL. Flask kiểm tra catalogue trước và sau bước này, đồng thời dừng indexer nếu người dùng hủy. Binary cũ vẫn dùng cách tạo manifest Python.
- Trên Windows, với 469.179 đường dẫn trong 1.000 thư mục, trung vị ba lần tạo manifest giảm từ 16,02 xuống 3,78 giây. Cả hai đường ghi đủ số tệp theo cùng revision.
- Pytest với hai binary Windows đạt 358 ca, bỏ qua 6 ca phụ thuộc nền tảng. Cả 8 ca audit, ca hủy indexer và ca kiểm tra manifest Rust đều đạt. Crate indexer đạt 14 ca. Bản indexer ARM64 mới build với target glibc 2.24 và qua kiểm tra ELF với yêu cầu cao nhất GLIBC_2.18. Kiểm thử runtime và đồng bộ `/opt/` trên NAS còn mở.

### Gắn cache quét trùng với phiên bản tệp

- Đã bỏ `_persist_rust_duplicate_report` sau khi tái hiện việc gắn hash cũ với metadata của tệp mới. `file_hashes` nhận cache do scanner Rust ghi trong lúc quét. Manifest, băm và trao đổi cache chạy trong tiến trình Rust. Python giữ API, điều phối, lease và xác minh dọn tệp.
- Khi cần đọc nội dung trên Linux, hasher mở tệp thường với `O_NOFOLLOW`, băm trên descriptor đã mở và kiểm tra phiên bản sau khi đọc. API đọc cache kiểm tra dấu `v2` gồm thiết bị, inode và ctime, nên thay tệp cùng kích thước và mtime vẫn bị phát hiện. Nhập partial của phiên bản mới xóa SHA cũ cùng đường dẫn. Xóa dòng cache lỗi chỉ áp dụng cho metadata và giá trị hash đã kiểm tra.
- Cache tiếp tục đọc TSV cũ. Các tên chứa tab, CR hoặc LF dùng dòng JSON đánh dấu riêng để giữ tên gốc. Bản dự phòng Python đọc cùng định dạng khi indexer mới chưa sẵn sàng.
- Poll trạng thái vẫn phát hiện tệp mất do thao tác ngoài API. Bước kiểm tra đĩa chạy ngoài khóa trạng thái, chỉ một poll thực hiện kiểm tra tại một thời điểm. Kết quả kiểm tra chỉ áp dụng cho báo cáo đã được kiểm tra.
- Bảng cache cũ được bổ sung trường thiếu khi mở, giữ nguyên các hash đã lưu. Bản ghi chưa có dấu phiên bản vẫn dùng quy tắc tương thích của cache cũ. Xác minh trước khi xóa vẫn dùng lease và bằng chứng trong `verified_file_hashes`.
- Pytest đạt 360 ca và bỏ qua 6 ca phụ thuộc nền tảng. Cả 8 ca audit, 34 ca Rust và 6/6 mẫu đối chiếu hash Rust với Python đều đạt. Hai binary và hai thư viện ARM64 build với target glibc 2.24, yêu cầu ELF cao nhất là GLIBC_2.18. Chưa chạy bản này trên NAS hoặc đồng bộ `/opt/`.

### Đối chiếu lại bằng rust-anything 5.1.0

- `profile` trên fixture 100.000 dòng ghi nhận bước tạo manifest Python chiếm 4,21 giây trong 5,22 giây của lần profile. `app record` ghi 12 ca ổn định từ đường Python dự phòng. `app replay` so manifest JSONL, dữ liệu SQLite sau nhập cache, nội dung xuất cache và fast index với binary Rust đã build.
- Replay đầu đạt 9/12. Rust fast index từng trả ba dạng đường dẫn mà Python từ chối, gồm thành phần `..`, dấu gạch chéo ngược và thành phần rỗng. Đã kiểm tra ngay trước khi xuất từng đường dẫn, giữ thứ tự duyệt giống Python và bổ sung test hồi quy. Replay lại bản ghi gốc đạt 12/12.
- Trên Windows với 100.000 mục, trung vị ba lượt fast index qua fixture là 2,99 giây với Python và 1,98 giây với Rust. Thời gian gồm chuẩn bị fixture, gọi binary và đọc JSON. Bản indexer ARM64 sau sửa tiếp tục yêu cầu ELF tối đa GLIBC_2.18.
- `gate` cấp crate cần metadata `rust-anything.json` do `bridge` tạo. Hai crate hiện dùng bridge riêng, nên bằng chứng của lượt này là `app replay`, test dự án và kiểm tra ABI. Chưa chạy bản mới trên NAS.

## 05/12/2026 — Tìm kiếm và mở thư mục trên Android

- Ô tìm ở Trang chủ và ô tìm trong tab Tệp đều tìm tên trên toàn NAS. Khi gõ trong tab Tệp, màn hình hiển thị danh sách kết quả tìm kiếm. Nguồn dữ liệu để mở một kết quả phải là chính danh sách đang hiển thị.
- Khi người dùng bấm vào thư mục, xóa từ khóa và yêu cầu phân trang cũ, đóng gợi ý, chọn lại **Tất cả**, rồi hiển thị nội dung thư mục từ trang đầu.
- Kiểm tra hồi quy trên Galaxy S21 Ultra qua ADB: trong tab Tệp, tìm `Kim Anh`, bấm đúng thư mục trong kết quả. Ô tìm phải trống, **Tất cả** được chọn và danh sách phải khớp khi duyệt trực tiếp. Lần xác nhận này thư mục có 204 mục. Cần thử cả ô tìm ở Trang chủ và ô tìm ngay trong tab Tệp vì chúng có đường xử lý riêng.
- Quy ước từ nay: mỗi tính năng hoàn thành và được người dùng xác nhận OK phải có mục trong KNOWBASE.md ghi hành vi đã chốt, cách kiểm tra lại và kết quả thực tế để tránh tái diễn lỗi.

## 05/12/2026 — Kiểm tra lại các luồng Rust trên Windows

- Toàn bộ `python -m pytest tests/ -v -rs` với hai CLI Rust đạt 371 ca, gồm đủ 8 ca audit. Bỏ qua 3 ca symlink do quyền trên Windows và 3 ca về quyền sở hữu tệp yêu cầu POSIX.
- Dùng `NAS_DUPLICATE_TEST_BINARY` và `NAS_INDEXER_TEST_BINARY` trỏ tới hai CLI trong `backend/rust_modules/*/target/release`. Nhóm test quét trùng, bridge indexer, cache hash và các luồng mới đạt 50/50. Python nạp được `nas_hasher_core.dll` từ thư mục build sẵn. Test dọn tệp 0 byte và tạo bản sao lưu giờ ghi `SKIPPED` nếu thiếu thư viện.
- Đối chiếu mã nguồn cho thấy quét theo lịch và quét thủ công gọi chung `_run_rust_duplicate_scan_worker`. Fixture chạy binary thật hiện kiểm tra đường thủ công. Cần kiểm thử lượt theo lịch và lỗi giữa chừng trên Linux với dữ liệu tổng hợp.
- Các CLI và DLL Windows là bản có sẵn. Cần build lại từ checkout hiện tại, kiểm tra ABI ARM64/glibc 2.24 và đo thời gian/RSS trên RK3328 trước khi kết luận về bản chạy trên NAS.

### Build lại từ checkout và kiểm tra quét theo lịch

- Đã cài Cargo 1.100.1, target `aarch64-unknown-linux-gnu`, Zig 0.17.1, cargo-zigbuild 0.24.1 và pyelftools 0.33 trên máy phát triển. Cross-build từng crate bằng `cargo zigbuild --locked --release -j 2 --target aarch64-unknown-linux-gnu.2.24` với target build trong thư mục tạm cục bộ.
- Build từ thư mục từng crate để Cargo áp dụng cấu hình Cortex-A53. Kiểm tra ELF của `nas_indexer`, `nas_hasher` và hai thư viện `.so` mới xác nhận kiến trúc AArch64 và yêu cầu tối đa GLIBC_2.18. Kiểm tra nạp thư viện trên Debian 9 và đo thời gian/RSS trên RK3328 vẫn còn mở.
- Thêm fixture quét theo lịch dùng cả hai CLI Rust, bắt buộc manifest Rust. Kiểm tra loại tệp ngoài catalogue và báo lỗi khi một tệp đã mất. Fixture gọi worker ngay trong test để chờ kết quả, còn lịch daemon trên NAS cần xác nhận riêng.
- Bản Windows build mới qua 37 ca Rust và 373 ca pytest. Sáu ca pytest bỏ qua gồm ba ca do thiếu quyền symlink Windows và ba ca cần POSIX. `nas_hasher verify` khớp 9/9 mẫu tổng hợp với Python `hashlib`. Bản ghi hash cũ còn nguyên, các tệp gốc của bản ghi nằm ở thư mục tạm trên máy khác.
- Benchmark tạo manifest trên Windows với 100.000 dòng catalogue tổng hợp và 100 thư mục. Trung vị ba lượt cho mỗi đường là 1,741 giây với Python và 0,468 giây với CLI Rust vừa build. So SHA-256 của JSONL đã chuẩn hóa xác nhận cùng nội dung và thứ tự ở cả sáu lượt.

### Tạo và giải nén ZIP tại NAS

- Nút Android **Giải nén tại NAS** gọi `/api/file/unzip`. Nhánh Python dự phòng dùng hậu tố `/` của mục ZIP để nhận diện thư mục trên Python 3.5.3. Tệp ZIP sai định dạng hoặc thiếu central directory trả HTTP 400 cùng thông báo.
- `/api/zip` tạo ZIP trong thư mục tạm cùng ổ, đóng ZIP rồi mới công bố qua `os.replace`. Rust kiểm tra cả lỗi flush. Nếu bước nén lỗi, giữ nguyên ZIP cũ và dọn thư mục tạm.
- Pytest đạt 375 ca và bỏ qua 6 ca phụ thuộc nền tảng. Bốn ca ZIP chạy riêng với DLL Windows mới và 22 ca Rust của `nas_hasher` đều đạt. Fixture ZIP bị cắt trả HTTP 400 và không tạo tệp giải nén. CLI và thư viện ARM64 mới vẫn yêu cầu tối đa GLIBC_2.18.
- SSH và API ping tới NAS qua LAN và Tailscale đều hết thời gian chờ trong lượt kiểm tra. Cần xác nhận tệp ZIP cụ thể và bản backend đang chạy khi NAS truy cập được.

### Thêm và xóa IP trong LAN Whitelist

- Android và màn HTML5 dùng chung ViewModel. Thêm bằng `POST`, xóa bằng `DELETE` tới `/api/lan/whitelist`, với JSON chỉ có trường `ip` hoặc `subnet`. Yêu cầu ghi vẫn dùng xác thực quản trị của NAS.
- Sau khi NAS xác nhận cập nhật, ViewModel tải lại danh sách. Lỗi từ NAS được hiển thị. Fixture Flask với firewall giả lập xác nhận payload cũ bị HTTP 400 và payload đúng thêm, xóa, đọc lại được cả IP lẫn CIDR, kể cả sau khi nạp lại file cấu hình thử.
- `:app:compileDebugKotlin` và `node --check` đạt. Pytest đạt 364 ca, bỏ qua 17 ca do nền tảng hoặc thiếu cấu hình CLI Rust của lượt chạy. API ping NAS qua LAN và Tailscale cùng hết thời gian chờ. Bản sửa chưa được cài lên điện thoại.

### Kiểm tra ZIP và whitelist trên NAS qua Tailscale

- SSH qua Tailscale xác thực bằng khóa máy chủ NAS đã lưu. `nas_api.service` đang hoạt động trên Python 3.5.3. API whitelist trả HTTP 200 với 23 IP và 0 CIDR. Payload Android cũ trả HTTP 400, danh sách và firewall đang dùng được giữ nguyên.
- API tạo và giải nén được ZIP tổng hợp, CRC hợp lệ. Buộc chạy nhánh Python của backend đang triển khai tái hiện lỗi `ZipInfo.is_dir`. Hàm dự phòng đã sửa trong checkout vượt qua fixture riêng trên chính Python 3.5.3 của NAS.
- `:app:assembleDebug` thành công, tạo `app/build/outputs/apk/debug/app-debug.apk` có bản sửa whitelist. APK debug chưa cài lên điện thoại.
- Thư viện ARM64 mới đối khớp SHA-256 sau khi sao chép, qua `ctypes.CDLL`, tạo ZIP, kiểm tra CRC và giải nén trên Debian 9. HDD dùng `noexec`, nên kiểm tra nạp thư viện trong thư mục riêng dưới `/tmp` và dọn ngay sau khi chạy. Backend đang dùng có MD5 khác checkout. Máy hiện tại thiếu checkout `D:\Android\NASWebDAV` để đối khớp bản triển khai theo quy định repo. Chưa thay file trong `/opt/` hay khởi động lại dịch vụ.


### Tối ưu toàn bộ 3 điểm nghẽn tìm kiếm Rust (`nas_indexer` 0.1.2) — 05/12/2026

- **Khắc phục `WinError 50` trên Windows pytest:** Thêm `stdin=subprocess.DEVNULL` cho các lệnh `subprocess.run` đọc-chỉ trong `backend/rust_bridge.py` (`build_fts_index`, `scan_photo_tags_rust`, capability probes) và `tests/test_rust_indexer_bridge.py`.
- **Giữ sidecar FTS5 đồng bộ khi cập nhật stat-only & idle:** `advance_fts_revision` (Rust RPC + Python `advance_fts_revision_stat_only`) tăng đơn điệu `fts_meta.catalogue_revision` khi `/api/search` cập nhật `size`/`mtime` tại chỗ; `schedule_fts_rebuild` kiểm tra `fts_sidecar_is_current` trước khi spawn nền và `_scan_file_index_pass` bỏ điều kiện `enumerated_dirs > 0` để luôn kiểm tra lệch revision.
- **FTS5 thích ứng theo độ chọn lọc (`try_search_via_fts`):** Dùng `file_fts` khi số ứng viên `<= min(6144, max(2*limit, 256, sqrt(limit*N*0.5)))`; với từ khóa phổ biến (`jpg`, `mp4`) chuyển thẳng sang quét thứ tự `idx_file_search_order` để không phải sort tập lớn.
- **Xác thực metadata & dựng URL trong Rust (`search_verified`):** `ParentBoundaryMemo` + `batch_symlink_metadata` (tối đa 4 luồng khi `>=16` tệp) + `is_unsafe_indexed_rel_path` (chặn `..`, `\`, `\0`, `.hidden`, `@eaDir`, `#recycle` cho cả tệp và thư mục) + `build_webdav_url`.
- **Kiểm tra & Benchmark (Windows + ARM64 glibc 2.24):**
  - `cargo test --offline --lib`: **17/17 passed**. `python -m pytest tests/ -q -rs` (với `NAS_INDEXER_TEST_BINARY` & `NAS_DUPLICATE_TEST_BINARY`): **377 passed, 6 skipped, 0 failed**.
  - Benchmark 100.000 dòng RPC uncached: `kim anh` **4,88 ms**, `jpg` **17,32 ms**; 300 kết quả có xác thực ranh giới + `lstat` + URL: Python **590,78 ms** vs Rust `search_verified` **59,93 ms** uncached (**24,84 ms** cached).
  - Binary ARM64 (`nas_indexer`, `libnas_indexer_core.so`) cross-build với target `aarch64-unknown-linux-gnu.2.24` có `EM_AARCH64` và tối đa `GLIBC_2.18`.
- **Triển khai tách riêng & đo thực tế trên NAS RK3328 (`100.90.135.102`, 404.218 dòng catalogue, FTS `(1, 5366)`):**
  - Tách riêng phần vá tìm kiếm/FTS5 lên `/opt/nas_api_server.py` (MD5 `df90cc241ceccc51e9d08df2b6072951`), `/opt/rust_bridge.py` (`97d3f55a1f65f4c570a0fcc2b6f78d60`), `/opt/nas_hasher/nas_indexer` (`d20a8af36dda979dd11344235f9a7513`), `/opt/nas_hasher/libnas_indexer_core.so` (`b12ce2b93d9eefef9ab9236ff77e28a0`); bản gốc được sao lưu tại `/opt/nas-search-rollback.20261205/`.
  - `ctypes.CDLL` + `py_compile` Python 3.5.3 đạt trên Debian 9; `systemctl restart nas_api` giữ nguyên tiến trình livestream `ffmpeg` đang chạy (`KillMode=process`).
  - Đo trực tiếp `/opt/nas_hasher/nas_indexer` trước vs sau trên NAS (uncached): `jpg` giảm từ **853,4–1690,4 ms** xuống **13,85–28,23 ms**; `kim anh` đạt **3,18–9,89 ms**.
  - Đo qua `/opt/rust_bridge.py` (`search_file_index_verified`, gồm SQL + ranh giới + `lstat` + URL): `kim anh` **17,19 ms** lượt đầu / **1,18–1,37 ms** lặp lại; `jpg` **34,91 ms** / **12,12–12,79 ms**; `kim` (300 mục) **20,51 ms** / **12,30–12,51 ms**.
  - Đồng bộ toàn bộ WIP `nas_hasher` (21/21 Rust tests, ARM64 `GLIBC_2.18`), `nas_api_server.py`, `rust_bridge.py`, `nas_work_coordinator.py` lên `/opt/` (backup `/opt/nas-full-rollback.20261205/`), khớp 100% MD5 cả 7 tệp giữa workspace và NAS; `pytest` đạt **377 passed, 6 skipped**.
  - Kiểm tra HTTP thật có xác thực (`Basic Auth`) trên NAS `127.0.0.1:5050`: `GET /api/search` trả `200 OK` (`kim anh` **19,47–20,06 ms**, `jpg` **44,43–44,66 ms**, `kim` 300 mục **42,04–44,22 ms**), `/api/status` **9,20 ms**, `/api/media/recent?kind=image` **71,24 ms**.
  - Kiểm tra thao tác ghi/xóa thật trên thư mục cô lập `_antigravity_e2e_20261205/` & `/tmp/` tại NAS: `POST /api/files/sync_mutation` (`200`, `synced=6`); `POST /api/zip` (`200`, `files_compressed=3`, `zip_size=715`, `testzip()` OK) + `POST /api/file/unzip` (`200`, `extracted=3`, khớp byte-for-byte kể cả tên tiếng Việt có dấu `+%`); `clean_aged_shallow_tmp_rust("/tmp")` xóa đúng 2 rác quá hạn và giữ nguyên tệp mới; `POST /api/disk/scan_duplicates` (`200`, `engine=rust_rayon`, `detected_groups=1`, `detected_wasted_bytes=4800`, `read_errors=0`, `server_auto_clean=True` tự giữ lại `dup_a.bin` và xóa `dup_b.bin`); `POST /api/disk/trash_batch` (`200`, `success_count=2`). Toàn bộ thư mục và dòng test đã dọn sạch sau khi chạy.
## 06/12/2026 — Xác nhận bản vá ZIP đang chạy qua Tailscale

- `/opt/nas_api_server.py` có MD5 `ef8e71fd4b9b02e7404e5ac6630b9c31`, khớp nguồn trên E:. Dịch vụ đang chạy bản này. Thư viện Rust đang cài nạp được bằng `ctypes` trên NAS.
- Fixture qua API thật xác nhận tạo ZIP, kiểm tra CRC, giải nén đúng nội dung và trả HTTP 400 cho ZIP bị cắt. `GET /api/lan/whitelist` trả 23 IP và 0 subnet. Lượt kiểm tra không thay đổi whitelist hay khởi động lại NAS.
- Pytest với hai CLI Rust đạt 378 ca, bỏ qua 6 ca do nền tảng. `:app:assembleDebug` tạo APK phiên bản `1.3.220`, mã 220. Khi thử cài đè, ADB không thấy Galaxy nên APK chưa được cài.

### Tiến trình giải nén ZIP

- Hộp thoại Android chung cho luồng Tệp và WebView báo tên ZIP, byte đã ghi, tổng byte giải nén, phần trăm và kết quả cuối. App đọc API theo mã tác vụ mỗi giây. WorkManager giữ kết quả cuối để hiện thông báo chính xác.
- NAS duy trì số byte trong thời gian POST giải nén. Rust báo mỗi MiB qua C-ABI. Khi thư viện cũ thiếu callback, Python đọc theo từng MiB. APK mới và backend mới cần chạy cùng nhau để có số liệu.
- Pytest đạt 379 ca, bỏ qua 6 do nền tảng. Fixture đọc được 1 MiB / 3 MiB trước khi mục ZIP duy nhất hoàn thành. APK debug build thành công. Bản ARM64 glibc 2.24 được nạp thử bằng `ctypes` trên NAS Debian 9, xác nhận callback ở từng MiB và lần ghi cuối. Chưa thử ZIP 8 GB, cài APK mới hoặc thay backend đang chạy.
- APK đã cài đè qua ADB, giữ dữ liệu ứng dụng. Backend tiến trình sau đó đã được triển khai qua Tailscale bằng cách ghép riêng ba hàm và route ZIP lên bản đang chạy, cùng bridge và thư viện ARM64. MD5 trên NAS lần lượt là `6523648dc2429b8bdb6fd254b53c74fb`, `c817ba356985586ab88aaafd7097e2ce3`, `5a12c470900d9fa1693da55c901ac845`. Bản khôi phục nằm tại `/srv/dev-disk-by-label-data/.nas-zip-progress-QO4c5DLY/rollback-V8LMQ6gf`.
- API thật trả tiến trình 4 MiB / 64 MiB khi đang giải nén một mục, rồi trả HTTP 200. Tiến trình FFmpeg đang ghi tiếp tục chạy sau khi cập nhật. Chưa chạy tệp ZIP 8 GB của người dùng.

## 07/12/2026 — Vá ZIP >4 GiB, Rà soát bảo mật & điểm nghẽn toàn dự án (`1.3.222`) & Bàn giao phối hợp cho Codex

### 1. Hành vi đã chốt (Quạt PWM, Tạm dừng tác vụ nền HDD, ZIP64 & Hiệu năng/Bảo mật)
- **Điều khiển quạt PWM & Tạm dừng tác vụ nền theo nhiệt độ/I/O HDD (`backend/nas_api_server.py` — Codex phụ trách hoàn thiện & deploy chốt):**
  - Khi NAS khởi động lại (`_restore_fan_state_on_boot`), giữ nguyên mức PWM thực tế hiện tại thay vì ép quạt về `0%` ở chế độ tự động (`auto`) hoặc tùy chỉnh (`custom`); watchdog đọc mức PWM thực tế và giữ quạt chạy ổn định trong vùng trễ (hysteresis).
  - Watchdog là nơi duy nhất áp dụng PWM cho chế độ `auto`/`custom` (qua `_fan_decide_target`); API cấu hình chỉ lưu ngưỡng, và logic quyết định dùng chung giữ nguyên thời gian chờ **10 phút** trước khi tắt quạt.
  - Tác vụ bảo trì nền nặng (`_background_heavy_work_allowed` / `_target_hdd_io_busy`) tự động tạm dừng khi nhiệt độ HDD đạt **≥ 50°C** hoặc mức bận I/O của ổ từ `/sys/block/<disk>/stat` duy trì **≥ 60%** qua khoảng đo ít nhất **2 giây**.
- **Nén/Giải nén ZIP dung lượng lớn & tên tiếng Việt (`ANTIGRAVITY-068` — `1.3.221` / `nas_hasher 0.1.2`):**
  - Đã xóa tệp `/srv/dev-disk-by-label-data/New folder/Thư mục 1.zip` bị cụt ở mốc 8,83 GiB từ phiên cũ (thiếu EOCD `PK\x05\x06`), giải phóng 8,83 GiB trên NAS và giữ nguyên thư mục gốc `Thư mục 1` (3.579 tệp).
  - Android `LongRunningApiWorker.kt`: áp dụng `readTimeout = 6 giờ` và tắt tự động `Result.retry()` cho cả `ZIP` lẫn `UNZIP`; `SmartToolsViewModel` & `FileBrowserViewModel` dùng `ExistingWorkPolicy.KEEP` theo `relativePath`; `String.toNasDisplayName()` giải mã chuẩn UTF-8 bảo toàn dấu `+`.
  - Rust `archive_worker.rs`: `zip_options_for_size` tự bật ZIP64 (`large_file(true)`) khi kích thước tệp `>= 0xFFF0_0000` (trừ hao 1 MiB Deflate) và kiểm tra `File::open` trước `start_file`.
- **Bảo mật & Triệt tiêu điểm nghẽn toàn dự án (`ANTIGRAVITY-070` — `1.3.222` / `nas_hasher 0.1.3` / `nas_indexer 0.1.3`):**
  - **Các chốt trong `backend/nas_api_server.py` mà Codex CẦN GIỮ NGUYÊN khi sửa tiếp & deploy:**
    1. `@requires_auth` trên `GET /api/search` (`api_fast_search`, đặt `def requires_auth` phía trên route này).
    2. Gộp batch `POST /api/files/sync_mutation` chạy trên 1 kết nối SQLite duy nhất với `SAVEPOINT sp_sync_mut` từng mục, 1 lần `bump_catalogue_revision` + `commit()` + `schedule_fts_rebuild()`, kèm khóa phạm vi B-tree `path >= ? AND path < ?` trước `substr(...)` trong `_sync_file_mutation`.
    3. Fast-return guard không khóa ghi DDL lặp lại ở `_hash_db()` và `_fingerprint_db()`; các covering/partial/timestamp indexes (`idx_file_time_path(mtime DESC,path,name,size,mime) WHERE is_dir=0`, `idx_file_image_path`, `idx_ai_tags_rev_cat_path`, `idx_system_logs_ts`, `idx_temp_hist_ts`, `idx_metrics_hist_ts`).
    4. Đóng `conn` trong `finally` tại `api_metrics_history` & `api_temperature_history`; đưa `os.stat` và ghi SQLite ra ngoài `_THUMB_NEG_CACHE_LOCK`; `_THUMB_STATUS_COUNTS_CACHE` theo `(INDEX_DB_PATH, catalogue_revision)`; cache `2,5s` ở `api_processes`; gộp `WHERE path IN (...)` ở `api_fingerprint_lookup`; memoize `realpath` thư mục cha ở `_duplicate_report_missing_paths` (giữ điều kiện `if len(groups) > 500:` ở `_refresh_duplicate_report_from_disk`).
  - **Bridge & Rust (`backend/rust_bridge.py`, `nas_indexer 0.1.3`, `nas_hasher 0.1.3`):**
    - `scan_directory_entries` ưu tiên gọi trực tiếp C-ABI zero-GIL `nas_indexer_scan_dir_json` trong tiến trình; `scan_directory`, `top_dirs_usage`, `storage_summary` chuyển sang làn RPC `"read"` (`_INDEXER_FAST_OPS`).
    - `nas_indexer/src/media_queries.rs`: `TIMELINE_TOTAL_CACHE` theo `(db_path, generation, catalogue_revision, start_ms, end_ms)` dừng quét ngay khi đủ `limit`.
    - `nas_hasher/src/duplicates.rs` & `thumb_checker.rs`: memoize `canonicalize()` theo thư mục cha và `drop(seen_inodes)` ngay sau Tầng 1.
  - **Android & HTML5 (`NasHtmlDashboard.kt`, `app.js`, `stats-426.js`, `build.gradle.kts`, `gradle.properties`):**
    - Tạm dừng poll 2 giây khi `!AppConfig.IS_APP_FOREGROUND`; dựng JSON state trên `Dispatchers.Default` kèm cache `O(1)` nhóm trùng lặp; `WebSettings.LOAD_DEFAULT`; truyền `&v=` cho thumbnail Timeline/Duplicate để ăn `LruCache` 8 MB; loại `#filesContainer, .f-meta` khỏi `stats-426.js` tránh 300 forced reflows; toggle `selectMode` tại chỗ; debounce tìm kiếm; `updateScrub` chỉ gọi `drawChart()`.

### 2. Trạng thái hiện tại trên NAS (`100.90.135.102`) & Ghi chú bàn giao trực tiếp cho Codex
- **Phân quyền tệp để tránh xung đột:** Antigravity **đã ngừng chỉnh sửa `backend/nas_api_server.py` và không deploy đè `/opt/nas_api_server.py` nữa** để Codex hoàn thiện nốt logic quạt/nhiệt độ/I/O và thực hiện lượt deploy backend chốt lên NAS.
- **Trạng thái các tệp ĐÃ triển khai trên NAS lúc `07/12/2026 13:26` (backup hoàn tác tại `/srv/dev-disk-by-label-data/.nas_rollback_20261207/`):**
  - `/opt/rust_bridge.py`: MD5 `e68c8a9d18af31b7a6203954327df7c4` (**đã khớp 100%** với `backend/rust_bridge.py` chuẩn LF).
  - `/opt/nas_hasher/libnas_hasher_core.so` (`v0.1.3`, `aarch64-unknown-linux-gnu.2.24`): MD5 `421e05e80ace3c2677b431173d1c68b8` (đã qua `ctypes.CDLL`).
  - `/opt/nas_hasher/nas_hasher` (`v0.1.3`, `glibc 2.24`): MD5 `3a406136e431ddce9344723608e7a858`.
  - `/opt/nas_hasher/libnas_indexer_core.so` (`v0.1.3`, `glibc 2.24`): MD5 `1c903ea94d59dcd6386930d789200e60` (đã qua `ctypes.CDLL`).
  - `/opt/nas_hasher/nas_indexer` (`v0.1.3`, `glibc 2.24`): MD5 `2ba660087650c7d997c8b763bc64321a`.
  - `/opt/nas_api_server.py`: hiện ở snapshot MD5 `4f5ffd6246e21822d21590272f0dd45a` (đã chuẩn hóa LF). **Codex không cần build/deploy lại 4 tệp Rust và `rust_bridge.py` nếu không sửa thêm** (thư mục `target/` local đã chạy `cargo clean` giải phóng 2,4 GiB); khi Codex hoàn thiện xong `backend/nas_api_server.py`, chỉ cần chuẩn hóa LF (`\n`), kiểm tra `python3 -m py_compile` (Python 3.5.3), cài nguyên tử vào `/opt/nas_api_server.py`, restart `nas_api.service` (`KillMode=process` bảo toàn `ffmpeg`) và đối khớp lại MD5.

### 3. Cách kiểm tra lại & Kết quả đã xác minh
- **Local:**
  - Python: `python -m pytest tests/ -v -rs` → **369–378 passed, 0 failed** (AST Python 3.5.3 đạt 100%).
  - Rust: `cargo test --lib` → `nas_indexer` **17/17 PASS**, `nas_hasher` **22/22 PASS**.
  - WebView JS: `node --check app/src/main/assets/html5/app.js` & `stats-426.js` → **0 lỗi**.
  - Android: `.\gradlew.bat testDebugUnitTest assembleDebug` → **196/196 unit tests PASS**, tạo `app/build/outputs/apk/debug/app-debug.apk` (`1.3.222`, `versionCode 222`).
- **Trên NAS thật (`100.90.135.102`, `WEBDAV_ROOT="/srv/dev-disk-by-label-data/New folder"`, DB `548 MB` tại `/srv/dev-disk-by-label-data/.naswebdav/nas-api-state/nas_index.db`, `354.484` mục media):**
  - `GET http://127.0.0.1:5050/api/search?q=jpg` không kèm thông tin xác thực hoặc sai mật khẩu trả **`HTTP 401`**.
  - `rust_bridge.scan_directory_entries` qua C-ABI zero-GIL phản hồi trong **20,71 ms**.
  - `photos_timeline` (`limit=60`) giảm từ **2.351,72 ms** (lượt lạnh đầu tiên) xuống **478,33 ms** ở các trang kế tiếp (**nhanh hơn ~4,9 lần**).

### 4. Kết quả deploy chốt backend (Codex, 07/12/2026)
- Chuẩn hóa LF và xác nhận local cùng `/opt/nas_api_server.py` đã đồng bộ trước publish: MD5 `4f5ffd6246e21822d21590272f0dd45a` ở cả hai phía; file staging được compile và cài nguyên tử với cùng nội dung.
- Trước khi publish, chạy `/usr/bin/python3 -m py_compile /opt/nas_api_server.py.next` trên NAS Python 3.5.3; thành công. Sau publish, compile lại `/opt/nas_api_server.py`; thành công.
- Backup trước triển khai: `/srv/dev-disk-by-label-data/.nas_rollback_20261207/nas_api_server.py.pre-fan-hdd-20261207` (MD5 `4f5ffd6246e21822d21590272f0dd45a`). Handoff và local đã đồng bộ trước khi publish nên nội dung backend không thay đổi byte; lượt này xác thực file bằng Python 3.5.3, cài nguyên tử cùng nội dung và restart dịch vụ để kích hoạt.
- `nas_api.service` active sau restart; `GET /api/status` không auth trả `401` đúng theo `@requires_auth`; cùng request với Basic Auth đọc nội bộ từ `/etc/nas/auth.conf` trả `200` (không in credential ra output). App Android gắn auth qua `tagCurrentAuth`/`fastApiClient`. Tiến trình `ffmpeg` PID `8681` vẫn còn trước và sau restart.
- Kiểm tra local cuối: `python -m pytest tests/test_work_idle_gate.py -q` → 10 passed; lần chạy toàn bộ trước đó → 378 passed, 17 skipped, 0 failed.

## 08/12/2026 — Bố cục WebView gọn và kiểm tra trên Galaxy

- APK debug 1.3.226 đã cài trên Galaxy SM-G998U1. Thanh điều hướng cao 52 px, thanh chọn tệp cao 44 px, thay hàng thao tác thường và bám sát mép trên khi cuộn. Số mục chọn hiển thị cố định. Màn Ứng dụng và Hộp công cụ dùng chung bố cục biểu tượng cạnh nhãn.
- Kiểm tra trên Galaxy tại 384 px. Chọn tất cả 120 ảnh, bỏ chọn rồi kéo được 7 mục. Khi cuộn 480 px, thanh chọn vẫn ở mép trên. Trước lượt chỉnh bố cục, đã tải hai bản JPEG 256.294 byte từ NAS vào Downloads/NASWebDAV và xác nhận SHA-256 của hai bản lưu trùng nhau.
- Chromium kiểm tra năm màn ở 320, 384, 768 và 1024 px, cùng 18 hộp thoại tại 320 px. Bộ audit Python đạt 8/8. Lượt chạy Python đầy đủ trên Windows đạt 355, bỏ qua 23 và lỗi 20, chủ yếu ở các kiểm thử Rust. Sửa giao diện nằm trong tài nguyên WebView và đóng gói bằng APK Android.

### Vị trí nút tạo tệp đã chốt

- Nút tròn **+** ở góc dưới bên phải màn Tệp, phía trên thanh điều hướng. Chạm để bung menu lên, chọn **Tải lên** hoặc **Tạo thư mục** để mở hộp thoại tương ứng. Khi chọn nhiều tệp, nút **+** được ẩn.
- Đã cài APK trên Galaxy, đo nút 44 × 44 px và cách thanh điều hướng 10 px. Cả hai mục mở đúng hộp thoại khi chạm. Chromium ở 320 px đã kiểm tra giao diện sáng/tối, bàn phím, Escape, Back và giảm chuyển động.

## 08/12/2026 — Tìm nhiều từ và whitelist máy tính

- Dùng API quản trị LAN whitelist để thêm IP Ethernet `192.168.100.77` cùng MAC của máy. Rule quản lý bởi NAS chỉ cho các cổng ứng dụng 5050, 5051 và 8822. Sau khi khởi động lại dịch vụ API, whitelist và rule vẫn có mặt. Máy tính nhận HTTP 200 qua LAN.
- Áp riêng bản vá tìm kiếm lên mã đang chạy trên NAS qua Tailscale. Python 3.5.3 biên dịch bản chờ thành công, dịch vụ trở lại active và MD5 khớp bản chờ `4434937eb01dfc2b25bfeabb54744b51`. Bản sao trước cập nhật ở `/opt/nas_api_server.py.before-search-20261208131452-3c7da063`. Không có tiến trình ffmpeg trước lúc khởi động lại.
- API NAS tìm đúng tệp thật từ truy vấn sáu từ, trả một kết quả trong 0,534 giây ở lượt kiểm tra này.
- Galaxy cài APK debug mới và cũng tìm đúng tệp bằng truy vấn sáu từ. Thử một MP4, thời gian phát tăng từ 2,07 lên 3,21 giây trong lúc bật rồi thoát toàn màn. Android xác nhận cửa sổ PiP của NASWebDAV và ghi nhận AudioTrack tiếp tục phát khoảng 22 giây. Chưa có phép đo độ mượt dài hạn hay mẫu tệp cụ thể người dùng báo lỗi.
