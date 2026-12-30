#define MyAppName "LiquidMusic"
#define MyAppVersion "3.1.0"
#define MyAppPublisher "LiquidMusic Open Source"
#define MyAppExeName "LiquidMusic.exe"

[Setup]
AppId={{8E7B42A1-4D9C-4E12-A9F5-61C8D3E4B209}
AppName={#MyAppName}
AppVersion={#MyAppVersion}
AppVerName={#MyAppName} {#MyAppVersion}
AppPublisher={#MyAppPublisher}
DefaultDirName={autopf}\{#MyAppName}
DefaultGroupName={#MyAppName}
AllowNoIcons=yes
PrivilegesRequired=lowest
PrivilegesRequiredOverridesAllowed=dialog
OutputDir={#OutDir}
OutputBaseFilename=LiquidMusic-Setup
SetupIconFile={#IconFile}
UninstallDisplayIcon={app}\{#MyAppExeName}
Compression=lzma2/normal
SolidCompression=yes
WizardStyle=modern
DisableProgramGroupPage=yes
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible

[Languages]
Name: "default"; MessagesFile: "compiler:Default.isl"

[Messages]
SetupWindowTitle=安装 — LiquidMusic {#MyAppVersion}
WelcomeLabel1=欢迎使用 LiquidMusic 安装向导
WelcomeLabel2=即将在你的电脑上安装 LiquidMusic {#MyAppVersion}（本地无损音乐空间）。%n%n内置完整运行环境与 FFmpeg，零命令行、零黑窗；卸载时默认完整保留你的个人音乐库。
FinishedHeadingLabel=LiquidMusic 安装完成
FinishedLabelNoIcons=LiquidMusic 已成功安装到你的电脑。
FinishedLabel=LiquidMusic 已成功安装。你可以直接勾选下方选项立即启动。

[Tasks]
Name: "desktopicon"; Description: "创建桌面快捷方式（推荐）"; GroupDescription: "快捷方式："

[Files]
Source: "{#StageDir}\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
Name: "{group}\{#MyAppName}"; Filename: "{app}\{#MyAppExeName}"; WorkingDir: "{app}"
Name: "{group}\使用说明"; Filename: "{app}\使用说明.html"
Name: "{group}\卸载 {#MyAppName}"; Filename: "{uninstallexe}"
Name: "{autodesktop}\{#MyAppName}"; Filename: "{app}\{#MyAppExeName}"; WorkingDir: "{app}"; Tasks: desktopicon

[Run]
Filename: "{app}\{#MyAppExeName}"; Description: "立即启动 LiquidMusic"; Flags: nowait postinstall skipifsilent

[UninstallDelete]
; 仅清理程序自身目录，严禁删除用户 %USERPROFILE%\Music\LiquidMusic 中的个人音乐库
Type: filesandordirs; Name: "{app}\_internal"
Type: filesandordirs; Name: "{app}\bin"
