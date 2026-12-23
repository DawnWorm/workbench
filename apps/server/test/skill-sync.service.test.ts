import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SkillSyncService } from '../src/services/skill-sync.service.js';

/** 造一个最小技能源目录（registry + 2 个技能 + 共享脚本） */
function makeSource(root: string): void {
  fs.mkdirSync(path.join(root, '_shared'), { recursive: true });
  fs.writeFileSync(path.join(root, '_shared', 'wb_api.py'), '# shared\n');
  fs.writeFileSync(
    path.join(root, '_registry.json'),
    JSON.stringify({
      version: '1.0.0',
      skills: [
        { name: 'skill-a', version: '1.0.0', entry: 'scripts/a.py', requires: ['_shared/wb_api.py'] },
        { name: 'skill-b', version: '1.0.0', entry: 'scripts/b.py' },
      ],
    }),
  );
  for (const name of ['skill-a', 'skill-b']) {
    fs.mkdirSync(path.join(root, name, 'scripts'), { recursive: true });
    fs.writeFileSync(path.join(root, name, 'SKILL.md'), `---\nname: ${name}\nversion: 1.0.0\n---\n# ${name}\n`);
    fs.writeFileSync(path.join(root, name, 'scripts', `${name.slice(-1)}.py`), '# entry\n');
  }
}

function main(): void {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-skill-sync-'));
  try {
    const source = path.join(base, 'source');
    const project = path.join(base, 'project');
    const home = path.join(base, 'home');
    makeSource(source);
    fs.mkdirSync(project, { recursive: true });
    fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
    // dsh 未安装：用于验证不支持跳过
    const service = new SkillSyncService({ sourceDir: source, projectRoot: project, homeDir: home });

    // 1) 项目级首次同步：created + 共享脚本 + 同步清单
    {
      const result = service.sync({ agentId: 'claude', scope: 'project' });
      assert.equal(result.synced, 2);
      assert.equal(result.conflicts.length, 0);
      assert.deepEqual(result.targetDirs, [path.join(project, '.claude', 'skills')]);
      const skillDir = path.join(project, '.claude', 'skills', 'skill-a');
      assert.ok(fs.existsSync(path.join(skillDir, 'scripts', 'a.py')), '技能脚本应被复制');
      assert.ok(fs.existsSync(path.join(skillDir, '.wb-skill.json')), '应写入同步清单');
      assert.ok(
        fs.existsSync(path.join(project, '.claude', 'skills', '_shared', 'wb_api.py')),
        '共享脚本应复制到目标根',
      );
      assert.equal(result.shared.length, 1, '应报告共享脚本状态');
      assert.equal(result.shared[0].action, 'created');
      assert.ok(
        fs.existsSync(path.join(project, '.claude', 'skills', '_shared', '.wb-shared.json')),
        '应写入共享脚本指纹清单',
      );
    }

    // 2) 幂等：版本相同跳过，不重复写入
    {
      const result = service.sync({ agentId: 'claude', scope: 'project' });
      assert.equal(result.synced, 0);
      assert.equal(result.skipped, 2);
      assert.equal(result.conflicts.length, 0);
      assert.equal(result.shared[0]?.action, 'skipped', '共享脚本未变应跳过');
    }

    // 3) 版本不同：产生冲突且不覆盖
    {
      const manifest = path.join(project, '.claude', 'skills', 'skill-a', '.wb-skill.json');
      fs.writeFileSync(manifest, JSON.stringify({ name: 'skill-a', version: '0.9.0', syncedAt: 1 }));
      const result = service.sync({ agentId: 'claude', scope: 'project' });
      assert.equal(result.conflicts.length, 1);
      assert.equal(result.conflicts[0].name, 'skill-a');
      assert.equal(result.conflicts[0].sourceVersion, '1.0.0');
      assert.equal(result.conflicts[0].targetVersion, '0.9.0');
      const kept = JSON.parse(fs.readFileSync(manifest, 'utf8')) as { version: string };
      assert.equal(kept.version, '0.9.0', '冲突时不得覆盖目标');
    }

    // 4) 显式覆盖：updated + 旧目录备份
    {
      const result = service.sync({ agentId: 'claude', scope: 'project', overwrite: ['skill-a'] });
      assert.equal(result.synced, 1);
      const manifest = JSON.parse(
        fs.readFileSync(path.join(project, '.claude', 'skills', 'skill-a', '.wb-skill.json'), 'utf8'),
      ) as { version: string };
      assert.equal(manifest.version, '1.0.0');
      const backups = fs.readdirSync(path.join(project, '.claude', 'skills', '.wb-skill-backup'));
      assert.equal(backups.length, 1, '覆盖前应备份旧目录');
      assert.ok(backups[0].startsWith('skill-a-0.9.0-'));
    }

    // 5) 冲突另存：不覆盖目标，另建目录
    {
      const manifest = path.join(project, '.claude', 'skills', 'skill-b', '.wb-skill.json');
      fs.writeFileSync(manifest, JSON.stringify({ name: 'skill-b', version: '0.5.0', syncedAt: 1 }));
      const result = service.sync({
        agentId: 'claude',
        scope: 'project',
        saveAs: { 'skill-b': 'skill-b-v1' },
      });
      assert.equal(result.conflicts.length, 0);
      assert.ok(fs.existsSync(path.join(project, '.claude', 'skills', 'skill-b-v1', 'SKILL.md')));
      const kept = JSON.parse(fs.readFileSync(manifest, 'utf8')) as { version: string };
      assert.equal(kept.version, '0.5.0');
    }

    // 5.5) 共享脚本陈旧：源变更 → 覆盖并备份旧目录（避免新脚本配旧 wb_api.py）
    {
      fs.writeFileSync(path.join(source, '_shared', 'wb_api.py'), '# shared v2\n');
      const result = service.sync({ agentId: 'claude', scope: 'project' });
      assert.equal(result.shared[0]?.action, 'updated', '源共享脚本变更应覆盖');
      assert.equal(
        fs.readFileSync(path.join(project, '.claude', 'skills', '_shared', 'wb_api.py'), 'utf8'),
        '# shared v2\n',
      );
      const backups = fs.readdirSync(path.join(project, '.claude', 'skills', '.wb-skill-backup'));
      assert.ok(
        backups.some((name) => name.startsWith('_shared-')),
        '覆盖共享脚本前应备份旧目录',
      );
      const again = service.sync({ agentId: 'claude', scope: 'project' });
      assert.equal(again.shared[0]?.action, 'skipped', '覆盖后指纹一致应跳过');
    }

    // 6) 用户级同步：写到 home
    {
      const result = service.sync({ agentId: 'claude', scope: 'user' });
      assert.equal(result.synced, 2);
      assert.ok(fs.existsSync(path.join(home, '.claude', 'skills', 'skill-a', 'SKILL.md')));
    }

    // 7) 不支持的 CLI：未安装（无 ~/.dsh）→ unsupported，不写文件
    {
      const result = service.sync({ agentId: 'dsh', scope: 'project' });
      assert.equal(result.synced, 0);
      assert.equal(result.skipped, 2);
      assert.ok(result.items.every((i) => i.action === 'unsupported'));
      assert.equal(fs.existsSync(path.join(project, '.dsh')), false);
    }

    console.log('skill-sync.service.test: OK');
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
}

main();
