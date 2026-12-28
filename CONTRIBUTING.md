# 参与贡献（Contributing to LiquidMusic）

感谢你关注 **LiquidMusic**！本项目坚持 **轻量化、零复杂部署、纯原生前端 + Python 标准库后端** 的核心理念，欢迎任何 Bug 修复、翻译完善、交互打磨与文档改进。

## 开发原则

1. **保持轻量**：不引入 React / Vue / Electron 等重型框架，保持低依赖和双击即开体验。
2. **保护用户本地文件**：任何涉及文件移动、写入或删除的功能都必须经过隔离临时目录测试，严禁破坏用户曲库或误删共享目录文件。
3. **前后端双重权限校验**：涉及修改、删除、主机目录或设置的接口必须同时在 `core/share_auth.py` 中强制校验管理员身份，禁止仅靠前端隐藏。
4. **触控端防闪烁**：修改 CSS 动效或玻璃材质时，请注意保留 `@media (pointer: coarse)` 下的稳态渲染策略。
5. **完整国际化**：新增界面文本请同步补充 `web_ui/locales/{zh-CN,en,ja,zh-TW}.js`。

## 本地开发与测试

```bash
# 1. 创建虚拟环境并安装核心依赖
python -m venv "程序文件（勿动）/.venv"
"程序文件（勿动）/.venv/Scripts/python" -m pip install -r "程序文件（勿动）/requirements.txt"

# 2. 使用隔离曲库目录启动开发服务（避免影响日常曲库）
LIQUIDMUSIC_DATA="./tmp_dev_library" LIQUIDMUSIC_PORT=8766 python "程序文件（勿动）/app.py"

# 3. 运行自动化后端安全与删除测试（全隔离临时目录）
python -m unittest discover -s "程序文件（勿动）/tests" -p "test_*.py" -v

# 4. 检查 Python 与前端 JS 语法
python -m py_compile "程序文件（勿动）/app.py" "程序文件（勿动）"/core/*.py
```

## 提交 Pull Request

- 请先创建清晰的 Issue 描述问题或建议，附上复现步骤与截图。
- 提交代码前确保自动化测试与语法检查全部通过，且未提交任何个人音频、配置、缓存或日志。
