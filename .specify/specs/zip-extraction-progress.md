# Tiến trình giải nén ZIP trên NAS

- Từ nút giải nén, ứng dụng hiển thị tên ZIP, số byte đã ghi trên tổng dung lượng giải nén và phần trăm. Khi NAS chưa có tổng dung lượng, hiển thị trạng thái chờ.
- Cập nhật theo byte trong từng mục ZIP, kể cả khi thư viện chỉ đang giải nén một tệp lớn. Thành công chỉ hiển thị sau khi NAS trả kết quả cuối.
- API hiện có chấp nhận mã theo dõi tùy chọn. Endpoint đọc tiến trình yêu cầu xác thực và chỉ trả số byte. NAS cũ vẫn giải nén được, giao diện hiển thị trạng thái chờ nếu chưa có API tiến trình.
- Đối chiếu đường Rust và Python, trường hợp ZIP một mục và lỗi giải nén. Kiểm tra tương thích Python 3.5.3 và build Android.
