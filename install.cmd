@echo off
rem Double-click this to install Claude File. It runs the installer straight from GitHub.
title Claude File setup
powershell -NoProfile -Command "irm https://raw.githubusercontent.com/DemianSu/claude-file-explorer/main/install.ps1 | iex"
echo.
pause
