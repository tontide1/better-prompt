# better-prompt — Product Demo

**Thời lượng:** 30–40 giây  
**Phong cách:** Minimalist, dark theme, smooth motion, developer-focused.  
**Ngôn ngữ:** Tiếng Anh, không voice-over.

## Scene 1 — Problem (0–5s)

Hiển thị người dùng đang nhập một prompt mơ hồ trong OpenCode:

`make the error messages clearer`

Text: **"You know what you want. But not how to ask."**

## Scene 2 — Introduction (5–10s)

Giới thiệu better-prompt và thực hiện lệnh:

`/better-prompt make the error messages clearer`

Text: **"Start with a rough idea."**

## Scene 3 — Research (10–18s)

Hiển thị helper chạy nền, đọc source code, file và documentation thực tế thông qua `glob`, `read`, `grep`.

Text:

- **"Understands your codebase."**
- **"Read-only by design."**

## Scene 4 — Transformation (18–25s)

So sánh Before/After giữa prompt ban đầu và prompt đã cải thiện. Highlight tên file, function, yêu cầu kỹ thuật và các ràng buộc thực tế.

Text: **"Deeper prompts. Not longer ones."**

## Scene 5 — Review & Approve (25–33s)

Hiển thị review dialog. Người dùng đọc, chỉnh sửa và nhấn Enter để gửi prompt.

Text: **"Review. Refine. Send."**

## Scene 6 — Closing (33–40s)

Hiển thị tên sản phẩm và GitHub URL.

**better-prompt**

*Better context. Better prompts.*

Read-only · Human-approved · Open source

**Built for OpenCode.**

## Production requirements

- Sử dụng VHS để quay TUI và HyperFrames để dựng video.
- Sử dụng giao diện và output thực tế của plugin.
- Tua nhanh thời gian chờ helper nếu cần, có chỉ báo tua nhanh.
- Ưu tiên typography, zoom, highlight và transition mượt.
- Không mô phỏng tính năng không tồn tại.
- Xuất `showcase.mp4` và `demo.gif`.

`https://github.com/charmbracelet/vhs`

`https://github.com/heygen-com/hyperframes`