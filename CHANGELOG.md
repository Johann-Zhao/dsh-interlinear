# Changelog

本文件记录本项目所有值得注意的变更，格式参考 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)，
版本号遵循 [SemVer](https://semver.org/lang/zh-CN/)。

## [Unreleased]

### Added
- M0 立项基线文档：总规划、需求规格（SRS）、架构设计、开源复用矩阵、开发流程与规范、路线图与 WBS、测试与质量计划
- 架构决策记录 ADR-0001（DSH 插件形态）、ADR-0002（复用优先）、ADR-0003（数据形态）、ADR-0004（引用绑定器自研）
- 需求基线 v1.1：新增 FR-TRANS 划词翻译、FR-LOOK 一扫即查、FR-ARCH 归档分类，均列为 P0

### Changed
- 产品形态由「独立桌面应用（Electron）」改为「DeepSeek Harness 插件（Host + Client）」
- 复用策略升级为工程铁律：社区有成熟开源件优先依赖/封装，自研需 ADR 说明

### Removed
- 旧规划中的 Tauri vs Electron 取舍讨论
- Zotero / obsidian-local-rest-api 作为必需组件的设计
- genanki / Anki 间隔重复（用户明确不做）

## [0.0.0] - 2026-10-20
### Added
- 项目初始化：目录结构、规划文档、前序方案留档
