# Chọn tệp và tải xuống

## Tiêu chí chấp nhận

- Chế độ chọn hiển thị nút Chọn tất cả ngay từ 0 mục. Nút áp dụng cho trang danh sách hoặc danh sách ảnh đang hiển thị, đổi thành Bỏ chọn tất cả khi đã chọn đủ.
- Có thể bấm từng mục hoặc kéo chọn nhiều mục liên tiếp trong danh sách, lưới và dòng thời gian. Trên màn hình cảm ứng, bắt đầu kéo từ ô chọn để phần còn lại của hàng vẫn cuộn được.
- Tìm kiếm, đổi trang và đổi thư mục không để sót mục đã chọn ngoài danh sách hiện hành. Không áp dụng tải xuống cho thư mục hoặc thùng rác.
- Nút tải ở trình xem ảnh, video, văn bản và quản lý tệp dùng cùng một luồng tải tệp gốc. Android lưu vào Downloads/NASWebDAV, giữ các bản trùng tên và dọn bản ghi dở dang khi tải lỗi. Thông báo phân biệt đang tải, lỗi, hoàn tất một phần và hoàn tất.

## Kế hoạch và kiểm tra

- [x] Đối chiếu thanh thao tác, trạng thái lựa chọn, phân trang và đường dẫn ảnh ở các điểm vào WebView.
- [x] Dùng MediaStore trên Android 10 trở lên và yêu cầu quyền ghi khi tải trên Android 8–9.
- [x] Kiểm thử chọn tệp và yêu cầu tải ảnh gốc trong Chromium với dữ liệu mô phỏng.
- [ ] Xác nhận trên Android có kết nối NAS bằng cách tải ảnh, mở tệp trong Downloads/NASWebDAV và đối chiếu dữ liệu ảnh gốc.

## Kết quả trên máy phát triển

- Chromium với dữ liệu mô phỏng kiểm tra được chọn bằng chuột, bàn phím và cảm ứng, đổi thư mục, thanh thao tác ở 320 px và đường dẫn ảnh gốc gửi tới cầu nối.
- Năm màn hình WebView được kiểm tra ở 320, 390, 768 và 1024 px. Mười tám hộp thoại công cụ mở, nhận tiêu điểm và đóng bằng Escape.
- Bộ kiểm thử audit bắt buộc đạt 8/8.

## Bố cục gọn trên toàn bộ giao diện WebView

- Các màn hình chính dùng chung mật độ cho thẻ, hàng công cụ và điều hướng. Các thao tác dài vẫn dễ đọc và vừa ở chiều rộng 320 px.
- Trang Ứng dụng và Hộp công cụ dùng cùng bố cục biểu tượng và nhãn. Màn đăng nhập, Trang chủ, Hệ thống, tài khoản và hộp thoại giữ phân cấp rõ, bớt viền sáng và khoảng trống.
- Chế độ chọn thay hàng thao tác tệp bằng đúng một thanh trong luồng bố cục, chỉ thanh này bám trên khi cuộn. Thư mục và tệp hiển thị thêm nội dung khi cuộn qua phần đầu.
- Kiểm tra các màn hình và hộp thoại bằng Chromium, sau đó cài APK và đối chiếu trên Galaxy.

### Mật độ hiển thị

- Nút lọc tệp có cùng chiều cao ở mọi trạng thái. Tiêu đề, bộ lọc và hành động nằm trên một hàng trong từng cụm.
- Giảm chiều cao khung tìm kiếm, điều hướng, thẻ công cụ và ảnh thu nhỏ. Giữ nhãn, thứ tự điều hướng và thao tác chọn bằng cảm ứng.

### Menu Tạo mới

- Thay hai nút cạnh nhau bằng một nút tròn ở góc dưới bên phải, ngay trên thanh điều hướng. Menu #475 bung lên và chỉ chứa Tải lên, Tạo thư mục. Hai mục dùng lại hộp thoại và điều kiện của từng thao tác.
- Menu mở bằng chạm hoặc phím mũi tên, đóng khi bấm ngoài, Escape hoặc Android Back. Chế độ giảm chuyển động mở và đóng ngay.

### Thu gọn phần đầu trang Tệp

- Nút cạnh đường dẫn ẩn hoặc hiện phần đầu trang, tìm kiếm, bộ lọc và sắp xếp. Đường dẫn, nút mở lại và cảnh báo thùng rác vẫn thấy được.
- Bỏ nút Làm mới trên thanh công cụ. Kéo xuống để làm mới và thao tác thử lại trong trạng thái lỗi vẫn hoạt động.

### Số đếm cạnh đường dẫn

- Hiện riêng số thư mục và số tệp theo bộ lọc, ẩn nhóm có số lượng bằng 0. Số đếm lấy từ kết quả trước khi chia trang.
