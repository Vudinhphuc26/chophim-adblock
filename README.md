# Chợ Phim AdBlock (Chrome Extension — Manifest V3)

Tiện ích mở rộng chặn toàn bộ quảng cáo trên **Chợ Phim** (`chophim.fit` và các tên miền mới tự động đồng bộ qua `u.gy/chophim`).

## Tính năng chính

1. **Cắt đoạn quảng cáo màu xanh giữa phim (`.m3u8`)**:
   - Can thiệp trực tiếp vào phản hồi `.m3u8` từ `fetch` và `XMLHttpRequest` trước khi trình phát HLS.js phân tích, cắt sạch phân đoạn quảng cáo (`#EXT-X-DISCONTINUITY` + `METHOD=NONE` + `/v<số>/...`, cùng heuristic an toàn đa server).
   - Loại bỏ hoàn toàn vạch xanh (`bg-emerald-400/85`) trên thanh tua và chuyển cảnh mượt không cần bấm nút bỏ qua.
   - Kèm lớp tự động bỏ qua / tua qua dự phòng nếu gặp nguồn phát lạ.
2. **Bỏ qua TVC đầu phim tức thì**:
   - Vô hiệu hóa chuyển hướng khi click và tự kết thúc trình phát TVC ngay khi xuất hiện (không phải chờ màn hình đen 3 giây).
3. **Chặn Popunder & 3 lớp Popup giữa màn hình**:
   - Tự giữ trạng thái đã đóng/miễn nhiễm trong `localStorage`, chặn `window.open` tới các trang cá cược/shortlink và ngăn hành vi mở tab ngầm khi click.
4. **Ẩn toàn bộ Banner & Script quảng cáo bên thứ 3**:
   - Chặn mạng đối với `bartererfaxtingling.com`, `analytics.chophim.app`, `/ads/webp/*` và ẩn sạch banner cố định/inline.
5. **Tự động bám tên miền mới từ `u.gy/chophim`**:
   - Tự dò tên miền đích của `https://u.gy/chophim` định kỳ và mỗi khi bạn mở liên kết rút gọn, tự động kích hoạt chặn quảng cáo cho tên miền mới mà không chạy script trên các trang web khác.
6. **Nút Skip Intro tùy chỉnh trên thanh phát phim (Phím `S`)**:
   - Thêm nút `Skip +1:30` (mặc định tua tiến 90 giây) ngay trên thanh điều khiển video (hoạt động cả khi Fullscreen) kèm nút chỉnh nhanh (`60s` / `85s` / `90s` / `120s` hoặc nhập `mm:ss` / số giây).
   - Tự động lưu thời lượng riêng cho từng bộ phim (ví dụ Naruto giữ `90s`, phim khác chỉnh `85s`) và hỗ trợ phím tắt `S`.

## Cách cài đặt trên Chrome / Edge / Brave / Cốc Cốc

### Cách 1: Tải bản Release `.zip` (Khuyên dùng)
1. Tải tệp `chophim-adblock-v1.2.0.zip` tại mục **Releases** của repository này và giải nén ra một thư mục.
2. Mở trình duyệt và truy cập `chrome://extensions` (hoặc `edge://extensions`).
3. Bật công tắc **Developer mode (Chế độ dành cho nhà phát triển)** ở góc trên bên phải.
4. Nhấn **Load unpacked (Tải tiện ích đã giải nén)** và chọn thư mục vừa giải nén (thư mục chứa `manifest.json`).
5. Ghim biểu tượng **Chợ Phim AdBlock** lên thanh công cụ để theo dõi thống kê, bật/tắt từng lớp chặn hoặc mở nhanh `u.gy/chophim`.

### Cách 2: Clone mã nguồn
```bash
git clone https://github.com/Vudinhphuc26/chophim-adblock.git
```
Sau đó mở `chrome://extensions` -> bật **Developer mode** -> **Load unpacked** -> chọn thư mục `chophim-adblock`.

## Cài đặt trên Firefox (128 trở lên, kể cả Firefox Android)

1. Tạo gói Firefox từ mã nguồn: `node tools/build-firefox.mjs` (ra `dist/chophim-adblock-firefox-v<phiên bản>.zip` và thư mục `dist/firefox`).
2. Cài tạm thời: mở `about:debugging#/runtime/this-firefox` -> **Load Temporary Add-on...** -> chọn `dist/firefox/manifest.json` (mất khi tắt Firefox).
3. Cài vĩnh viễn: Firefox bản chính thức chỉ nhận add-on đã ký. Hãy dùng Firefox Developer Edition / Nightly (đặt `xpinstall.signatures.required` = `false` trong `about:config`) rồi cài file `.zip`, hoặc gửi lên addons.mozilla.org để ký.
4. Sau khi cài, vào `about:addons` -> **Chợ Phim AdBlock** -> **Permissions** và cho phép truy cập mọi trang web (Firefox không tự cấp quyền host).

## Kiểm thử mã nguồn

```bash
node tests/verify-extension.mjs
```

## Giấy phép

Phát hành theo giấy phép [MIT](LICENSE).
