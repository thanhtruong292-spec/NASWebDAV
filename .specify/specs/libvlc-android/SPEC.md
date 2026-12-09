# LibVLC trong trình phát Android

- Mở video NAS bằng LibVLC ổn định trong ứng dụng, giữ tùy chọn mở trình phát ngoài. Các lối vào Android dùng chung trình phát LibVLC.
- NAS cung cấp byte gốc qua HTTP/WebDAV với Range. Proxy chỉ nghe loopback và chuyển tiếp xác thực. Giải mã phần cứng hoặc phần mềm trên điện thoại. Không có chuyển mã trên NAS.
- Có phát/tạm dừng, tua, toàn màn, tốc độ, âm thanh/phụ đề khi có track và PiP Android với điều khiển phát/tạm dừng. PiP giữ phiên phát, dừng và giải phóng bộ giải mã khi đóng.
- Xác minh APK trên Galaxy, thử MP4 và ít nhất một định dạng khác nếu có mẫu phù hợp, kiểm tra tua và phát tiếp trong PiP. Báo rõ mẫu hoặc thao tác chưa kiểm tra.
## Giao diện và tốc độ mở video

- Điều khiển bằng biểu tượng trong một cụm gọn, thanh tua mảnh, tự ẩn khi phát. Giữ PiP, kênh âm thanh, phụ đề và tốc độ.
- Chạm đúp hai bên để tua 10 giây. Có đổi cách lấp khung hình và xoay màn hình.
- Đo từ thao tác mở đến khung hình quan sát được trên cùng mẫu NAS. Giữ đường truyền tệp gốc, kiểm tra lại PiP và tua sau thay đổi.

## Tua trong PiP

- PiP dùng duy nhất thanh điều khiển HTML5 tùy chỉnh trong WebView; không đăng ký RemoteAction phát/tua mặc định của Android.
- Nút trong thanh PiP điều khiển cùng phiên LibVLC và không rời PiP.

## Một phiên video có giao diện

- Mọi lối mở video NAS trên Android dùng một phiên sở hữu độc quyền. Mở video mới dừng phiên cũ trước, kể cả phiên PiP đang phát.
- Phiên phát được phép hoạt động trong màn video đang thấy hoặc PiP. Khi Activity dừng hiển thị, đóng phiên và hủy cả kết nối đang tải.
- Kiểm tra mở A → PiP → mở B, sau đó đóng PiP. Kiểm tra hai chiều tua bằng thời gian LibVLC báo sau thao tác.

## Điều khiển HTML5 và cửa sổ nổi trong app

- WebView cục bộ vẽ thanh tua, điều khiển, trạng thái tải và menu âm thanh, phụ đề, tốc độ. LibVLC vẽ khung hình và giữ một phiên duy nhất.
- Thu nhỏ trong NASWebDAV giữ nguyên phiên, cho kéo qua vùng trống, mở rộng và đóng. Home hoặc nút PiP hệ thống dùng cửa sổ Android; đóng video hoặc mất cửa sổ hiển thị phải dừng phiên.
- Kiểm tra phát, tua, đổi kích thước, di chuyển cửa sổ và hệ thống PiP trên Galaxy.

## Tắt tiếng video

- Nút loa ở màn toàn màn hình và cửa sổ nổi dùng chung trạng thái tắt tiếng của phiên LibVLC. Bật lại khôi phục âm lượng trước đó, video vẫn chạy trong khi tắt tiếng.

## Lặp trong cửa sổ nổi

- Menu lặp hỗ trợ lặp toàn bộ video và đánh dấu A, B theo vị trí phát. B cách A tối thiểu một giây. Lặp A–B được ưu tiên khi hai mốc hợp lệ. Chọn lặp cả video sẽ xóa mốc đoạn.
- Trạng thái dùng chung phiên LibVLC trong toàn màn, cửa sổ nổi và PiP hệ thống. Khi đóng video, vòng lặp kết thúc cùng phiên.

## Thanh công cụ PiP tùy chỉnh

- Các nút đóng, tắt tiếng, đổi kích thước, PiP, âm thanh/phụ đề, tua và lặp nằm trong thanh điều khiển dưới video; phần trên chỉ giữ tiêu đề/kéo cửa sổ.
- Trong PiP hệ thống, WebView hiển thị cùng thanh điều khiển HTML5 và giữ các nút hiện trên cửa sổ. Không gửi bộ nút phát/tua RemoteAction mặc định của Android để tránh chồng hai giao diện.
- PiP dùng tỉ lệ 16:10 để dành chỗ ổn định cho thanh công cụ; căn thanh, timeline và menu lặp trong vùng hiển thị PiP.
