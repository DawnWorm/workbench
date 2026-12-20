#!/usr/bin/env python3
"""运行时下载安装：官方源白名单 + SHA256 校验 + 安装前二次确认 + 失败回滚。

安全底线：
- 只允许白名单官方域名（含跳转后的最终地址）；
- manifest 必须给出 sha256，校验不通过即删除下载文件并中止；
- 安装目标必须位于用户主目录或当前项目根之内；
- 安装前展示命令与目标路径并二次确认；失败时回滚到安装前状态。

manifest 示例（JSON）：
{
  "name": "node",
  "version": "24.14.1",
  "url": "https://nodejs.org/dist/v24.14.1/node-v24.14.1-darwin-arm64.tar.gz",
  "sha256": "<官方 SHASUMS 中的校验和>",
  "dest": "/Users/me/.workbench/runtimes/node-v24.14.1"
}
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import shutil
import sys
import tarfile
import tempfile
import time
import urllib.parse
import urllib.request
import zipfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from wb_api import ConfirmAborted, confirm  # noqa: E402

# 官方下载源白名单；github.com 仅用于 Adoptium 官方 releases（其下载会跳转至此）
WHITELIST_HOSTS = {
    "nodejs.org",
    "www.python.org",
    "python.org",
    "adoptium.net",
    "github.com",
}


class InstallError(RuntimeError):
    """安装失败（校验 / 解包 / 作用域越界）。"""


def _host(url: str) -> str:
    return urllib.parse.urlparse(url).hostname or ""


def _is_within(path: Path, root: Path) -> bool:
    try:
        path.resolve().relative_to(root.resolve())
        return True
    except ValueError:
        return False


def validate_manifest(manifest: dict, scope_root: Path) -> dict:
    url = str(manifest.get("url") or "")
    sha = str(manifest.get("sha256") or "").lower()
    dest = Path(str(manifest.get("dest") or "")).expanduser()
    if not url:
        raise InstallError("manifest 缺少 url")
    if _host(url) not in WHITELIST_HOSTS:
        raise InstallError(f"下载源不在官方白名单：{_host(url)}")
    if len(sha) != 64 or any(c not in "0123456789abcdef" for c in sha):
        raise InstallError("manifest 必须提供合法的 sha256（64 位十六进制）")
    if not str(dest):
        raise InstallError("manifest 缺少 dest")
    home = Path.home()
    if not (_is_within(dest, home) or _is_within(dest, scope_root)):
        raise InstallError(f"安装目标越界（仅允许用户主目录或项目根内）：{dest}")
    return {
        "name": manifest.get("name") or "runtime",
        "version": manifest.get("version") or "",
        "url": url,
        "sha256": sha,
        "dest": str(dest),
    }


def _sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as fh:
        for chunk in iter(lambda: fh.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def _download(url: str, target: Path) -> None:
    req = urllib.request.Request(url, headers={"User-Agent": "workbench-doctor/1.0"})
    with urllib.request.urlopen(req, timeout=300) as resp:
        final_host = _host(resp.geturl())
        if final_host not in WHITELIST_HOSTS:
            raise InstallError(f"跳转后的下载源不在白名单：{final_host}")
        with target.open("wb") as fh:
            shutil.copyfileobj(resp, fh)


def _safe_members_tar(tf: tarfile.TarFile, dest: Path):
    for member in tf.getmembers():
        member_path = (dest / member.name).resolve()
        if not _is_within(member_path, dest):
            raise InstallError(f"压缩包含越界路径：{member.name}")
        yield member


def _safe_members_zip(zf: zipfile.ZipFile, dest: Path):
    for name in zf.namelist():
        member_path = (dest / name).resolve()
        if not _is_within(member_path, dest):
            raise InstallError(f"压缩包含越界路径：{name}")
        yield name


def _extract(archive: Path, dest: Path) -> None:
    dest.mkdir(parents=True, exist_ok=True)
    lower = archive.name.lower()
    if lower.endswith((".tar.gz", ".tgz", ".tar.xz", ".tar.bz2", ".tar")):
        with tarfile.open(archive) as tf:
            tf.extractall(dest, members=_safe_members_tar(tf, dest))
        return
    if lower.endswith(".zip"):
        with zipfile.ZipFile(archive) as zf:
            zf.extractall(dest, members=_safe_members_zip(zf, dest))
        return
    raise InstallError(f"不支持的压缩格式：{archive.name}")


def install(manifest: dict, scope_root: Path, argv=None) -> dict:
    plan = validate_manifest(manifest, scope_root)
    confirm(
        {
            "action": "install_runtime",
            "name": plan["name"],
            "version": plan["version"],
            "url": plan["url"],
            "sha256": plan["sha256"],
            "dest": plan["dest"],
            "note": "安装前已校验白名单与 SHA256 要求；失败自动回滚",
        },
        danger=True,
        argv=argv,
    )

    dest = Path(plan["dest"])
    backup = None
    work = Path(tempfile.mkdtemp(prefix="wb-install-"))
    archive = work / Path(urllib.parse.urlparse(plan["url"]).path).name
    try:
        _download(plan["url"], archive)
        actual = _sha256_file(archive)
        if actual != plan["sha256"]:
            raise InstallError(f"SHA256 校验失败：期望 {plan['sha256']}，实际 {actual}")
        if dest.exists():
            backup = dest.with_name(f"{dest.name}.bak-{int(time.time())}")
            dest.rename(backup)
        _extract(archive, dest)
        return {"ok": True, "dest": str(dest), "backup": str(backup) if backup else None}
    except Exception as exc:  # 回滚后继续抛错
        if dest.exists():
            shutil.rmtree(dest, ignore_errors=True)
        if backup and backup.exists():
            backup.rename(dest)
        raise InstallError(f"安装失败已回滚：{exc}") from exc
    finally:
        shutil.rmtree(work, ignore_errors=True)


def main(argv=None) -> None:
    parser = argparse.ArgumentParser(description="运行时下载安装（白名单 + SHA256 + 二次确认 + 回滚）")
    parser.add_argument("--manifest", required=True, help="manifest JSON 文件路径")
    parser.add_argument("--scope", default=os.getcwd(), help="允许安装的项目根（默认当前目录）")
    parser.add_argument("--yes", action="store_true", help="无头环境显式确认")
    args = parser.parse_args(argv)
    manifest = json.loads(Path(args.manifest).read_text(encoding="utf-8"))
    try:
        result = install(manifest, Path(args.scope), argv=sys.argv[1:])
        print(json.dumps(result, ensure_ascii=False, indent=2))
    except ConfirmAborted as e:
        print(f"[已中止] {e}", file=sys.stderr)
        raise SystemExit(2)
    except InstallError as e:
        print(f"[安装失败] {e}", file=sys.stderr)
        raise SystemExit(1)


if __name__ == "__main__":
    main()
