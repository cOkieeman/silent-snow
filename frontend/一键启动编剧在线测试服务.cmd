@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo.
echo ====================================================================
echo 正在启动《哀鸿 · 雪落无声》编剧安全在线测试服务（默认端口 4188）
echo 提示：如需固定口令，可先 set XUELUO_PREVIEW_TOKEN=你的口令 再启动
echo ====================================================================
echo.
node ".\scripts\start-writer-preview.mjs"
echo.
pause
