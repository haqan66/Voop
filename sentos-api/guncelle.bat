@echo off
chcp 65001 >nul
cd /d "%~dp0"
py -3 sentos_db.py guncelle %*
if errorlevel 1 (echo. & echo HATA olustu. & pause & exit /b 1)
start "" "data\panel.html"
