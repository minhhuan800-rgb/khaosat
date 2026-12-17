@echo off
setlocal EnableExtensions
title Build APK - Khao sat dia hinh
cd /d "%~dp0"
set "ROOT=%~dp0"
set "APP=%ROOT%survey-app"
set "APK_OUT=%ROOT%APK"
set "APP_NAME=Khao sat dia hinh"
set "APP_ID=vn.khaosat.diahinh"
set "SDK_CMD_URL=https://dl.google.com/android/repository/commandlinetools-win-11076708_latest.zip"

echo.
echo ==============================================
echo    BUILD APK - KHAO SAT DIA HINH
echo ==============================================
echo.
echo Lan dau chay se tu cai Node.js, JDK 21, Android SDK va tai thu vien.
echo Mat khoang 20-40 phut va can khoang 5 GB o dia. Hay giu ket noi Internet.
echo.

if not exist "%ROOT%index.html" (
  echo [LOI] Khong tim thay index.html. Hay dat build_apk.bat cung thu muc voi cac file web.
  goto :fail
)

echo [1/5] Kiem tra Node.js...
call :ensure_node
if errorlevel 1 goto :fail

echo [2/5] Kiem tra JDK 21...
call :ensure_java
if errorlevel 1 goto :fail

echo [3/5] Kiem tra Android SDK...
call :ensure_sdk
if errorlevel 1 goto :fail

echo [4/5] Chuan bi du an Capacitor, them quyen GPS va Camera...
call :prepare_project
if errorlevel 1 goto :fail

echo [5/5] Bien dich APK...
cd /d "%APP%\android"
call gradlew.bat assembleDebug
if errorlevel 1 (
  echo [LOI] Bien dich that bai. Hay doc thong bao loi phia tren.
  goto :fail
)

if not exist "%APK_OUT%" mkdir "%APK_OUT%"
copy /Y "%APP%\android\app\build\outputs\apk\debug\app-debug.apk" "%APK_OUT%\KhaoSatDiaHinh.apk" >nul
if errorlevel 1 (
  echo [LOI] Khong sao chep duoc file APK.
  goto :fail
)

echo.
echo ==============================================
echo  THANH CONG! File APK nam tai:
echo  %APK_OUT%\KhaoSatDiaHinh.apk
echo ==============================================
start "" "%APK_OUT%"
cd /d "%ROOT%"
pause
exit /b 0

:fail
echo.
echo Da dung lai. Sua loi o tren roi chay lai build_apk.bat.
cd /d "%ROOT%"
pause
exit /b 1


rem ==================== CAC HAM PHU ====================

:ensure_node
set "PATH=%ProgramFiles%\nodejs;%PATH%"
where node >nul 2>&1
if not errorlevel 1 exit /b 0
echo Dang cai Node.js LTS bang winget...
winget install -e --id OpenJS.NodeJS.LTS --accept-package-agreements --accept-source-agreements
set "PATH=%ProgramFiles%\nodejs;%PATH%"
where node >nul 2>&1
if errorlevel 1 (
  echo [LOI] Chua cai duoc Node.js. Hay tai va cai tai https://nodejs.org roi chay lai.
  exit /b 1
)
exit /b 0

:ensure_java
set "JDK_DIR="
for /d %%D in ("%ProgramFiles%\Eclipse Adoptium\jdk-21*") do set "JDK_DIR=%%D"
if defined JDK_DIR goto :java_ready
echo Dang cai JDK 21 bang winget...
winget install -e --id EclipseAdoptium.Temurin.21.JDK --accept-package-agreements --accept-source-agreements
for /d %%D in ("%ProgramFiles%\Eclipse Adoptium\jdk-21*") do set "JDK_DIR=%%D"
if not defined JDK_DIR (
  echo [LOI] Chua cai duoc JDK 21. Hay tai va cai tai https://adoptium.net roi chay lai.
  exit /b 1
)
:java_ready
set "JAVA_HOME=%JDK_DIR%"
set "PATH=%JAVA_HOME%\bin;%PATH%"
exit /b 0

:ensure_sdk
set "ANDROID_HOME=%LOCALAPPDATA%\Android\Sdk"
set "SDKM=%ANDROID_HOME%\cmdline-tools\latest\bin\sdkmanager.bat"
if exist "%SDKM%" goto :sdk_install
echo Dang tai cong cu dong lenh Android SDK, khoang 150 MB...
if not exist "%ANDROID_HOME%" mkdir "%ANDROID_HOME%"
powershell -NoProfile -ExecutionPolicy Bypass -Command "$ProgressPreference='SilentlyContinue'; $ErrorActionPreference='Stop'; $z=Join-Path $env:TEMP 'cmdtools.zip'; $t=Join-Path $env:TEMP 'cmdtools'; Invoke-WebRequest -UseBasicParsing '%SDK_CMD_URL%' -OutFile $z; if (Test-Path $t) { Remove-Item -Recurse -Force $t }; Expand-Archive -Force $z $t; New-Item -ItemType Directory -Force (Join-Path '%ANDROID_HOME%' 'cmdline-tools') | Out-Null; Move-Item -Force (Join-Path $t 'cmdline-tools') (Join-Path '%ANDROID_HOME%' 'cmdline-tools\latest')"
if errorlevel 1 (
  echo [LOI] Khong tai duoc Android SDK. Hay cai Android Studio tai https://developer.android.com/studio roi chay lai.
  exit /b 1
)
:sdk_install
echo Dang kiem tra va cai goi Android SDK can thiet...
echo y| call "%SDKM%" --licenses >nul 2>&1
echo y| call "%SDKM%" "platforms;android-35" "platforms;android-36" "build-tools;36.0.0" "platform-tools" >nul
if errorlevel 1 (
  echo [LOI] Cai goi Android SDK that bai. Kiem tra ket noi mang roi chay lai.
  exit /b 1
)
exit /b 0

:prepare_project
if not exist "%APP%\www" mkdir "%APP%\www"
for %%F in (index.html style.css app.js cad-gis.js survey-math.js stakeout.js cogo.js manifest.json sw.js) do copy /Y "%ROOT%%%F" "%APP%\www\" >nul
if exist "%ROOT%icons" xcopy "%ROOT%icons" "%APP%\www\icons\" /E /I /Y >nul
if exist "%APP%\www\vendor\proj4.js" goto :patch_html
call :get_vendor
if errorlevel 1 (
  echo [LOI] Khong tai duoc thu vien Leaflet, proj4, JSZip. Kiem tra Internet roi chay lai.
  exit /b 1
)
:patch_html
call :patch_html_file
if errorlevel 1 exit /b 1
cd /d "%APP%"
if not exist package.json call npm init -y >nul
if not exist "node_modules\@capacitor\core" call npm install @capacitor/core @capacitor/android
if errorlevel 1 exit /b 1
if not exist "node_modules\@capacitor\cli" call npm install -D @capacitor/cli@latest
if errorlevel 1 exit /b 1
if not exist "%APP%\android" (
  call npx cap init "%APP_NAME%" "%APP_ID%" --web-dir=www
  if errorlevel 1 exit /b 1
  call npx cap add android
  if errorlevel 1 exit /b 1
)
call :patch_manifest
if errorlevel 1 exit /b 1
call npx cap sync android
if errorlevel 1 exit /b 1
exit /b 0

:get_vendor
echo Dang tai thu vien Leaflet, proj4, JSZip ve may de chay offline...
powershell -NoProfile -ExecutionPolicy Bypass -Command "$ProgressPreference='SilentlyContinue'; $ErrorActionPreference='Stop'; $w='%APP%\www\vendor'; New-Item -ItemType Directory -Force (Join-Path $w 'leaflet') | Out-Null; Invoke-WebRequest -UseBasicParsing 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.css' -OutFile (Join-Path $w 'leaflet\leaflet.css'); Invoke-WebRequest -UseBasicParsing 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.js' -OutFile (Join-Path $w 'leaflet\leaflet.js'); Invoke-WebRequest -UseBasicParsing 'https://cdn.jsdelivr.net/npm/proj4@2.9.2/dist/proj4.js' -OutFile (Join-Path $w 'proj4.js'); Invoke-WebRequest -UseBasicParsing 'https://cdnjs.cloudflare.com/ajax/libs/jszip/3.10.1/jszip.min.js' -OutFile (Join-Path $w 'jszip.min.js')"
exit /b %errorlevel%

:patch_html_file
powershell -NoProfile -ExecutionPolicy Bypass -Command "$p='%APP%\www\index.html'; $x=[IO.File]::ReadAllText($p); $x=$x.Replace('https://unpkg.com/leaflet@1.9.4/dist/leaflet.css','vendor/leaflet/leaflet.css').Replace('https://unpkg.com/leaflet@1.9.4/dist/leaflet.js','vendor/leaflet/leaflet.js').Replace('https://cdn.jsdelivr.net/npm/proj4@2.9.2/dist/proj4.js','vendor/proj4.js').Replace('https://cdnjs.cloudflare.com/ajax/libs/jszip/3.10.1/jszip.min.js','vendor/jszip.min.js'); [IO.File]::WriteAllText($p,$x)"
exit /b %errorlevel%

:patch_manifest
powershell -NoProfile -ExecutionPolicy Bypass -Command "$f=(Resolve-Path 'android\app\src\main\AndroidManifest.xml').Path; $x=[IO.File]::ReadAllText($f); if ($x -notlike '*ACCESS_FINE_LOCATION*') { $add='<uses-permission android:name=~android.permission.ACCESS_FINE_LOCATION~ /><uses-permission android:name=~android.permission.ACCESS_COARSE_LOCATION~ /><uses-permission android:name=~android.permission.CAMERA~ /><uses-feature android:name=~android.hardware.camera~ android:required=~false~ />'.Replace('~', [string][char]34); $x=$x.Replace('<application', $add + '<application'); [IO.File]::WriteAllText($f,$x); Write-Host 'Da them quyen GPS va Camera vao AndroidManifest.xml' } else { Write-Host 'Quyen GPS va Camera da co san' }"
exit /b %errorlevel%
