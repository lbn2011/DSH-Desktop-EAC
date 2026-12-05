#!/usr/bin/env python3
"""t196 local evidence runner; never changes probe, workflow or product sources."""
import datetime
import fcntl
import hashlib
import json
import os
import pathlib
import platform
import re
import shlex
import shutil
import subprocess
import sys
import time
import traceback
import uuid

ROOT = pathlib.Path(__file__).resolve().parents[3]
EVIDENCE = ROOT / 'reports/t196-native-ci/local-r3'
REPORT = 'reports/t196-local-r3-results.md'
SCRIPT = pathlib.Path(__file__).resolve()
LOCK = '/data/qt-phase3/logs/verify.lock'
FILES = [
    'reports/t188-evidence/first-window-ab.mjs',
    'reports/t188-evidence/first-window-ab.selfcheck.mjs',
    'reports/t188-evidence/first-window-ab.review.selfcheck.mjs',
    'reports/t188-evidence/windows-native-acceptance.mjs',
    'reports/t188-evidence/windows-native-acceptance.selfcheck.mjs',
    'reports/t188-evidence/enum-top-level-windows.ps1',
    '.github/workflows/windows-native-probe.yml',
    'dsh-desktop/scripts/qt-artifacts.lock.json',
]
COMMANDS = [['node', '--check', name] for name in FILES[:5]] + [
    ['node', 'reports/t188-evidence/first-window-ab.mjs', '--self-check'],
    ['node', '--test', '--test-concurrency=1', FILES[1], FILES[2], FILES[4]],
]

def now():
    return datetime.datetime.now(datetime.timezone.utc).isoformat()

def digest(data):
    return hashlib.sha256(data).hexdigest()

def save(path, data):
    path.write_text(json.dumps(data, ensure_ascii=False, indent=2) + '\n')

def git(*args):
    result = subprocess.run(['git', *args], cwd=ROOT, capture_output=True, check=True)
    return result.stdout

def own_path(name):
    return name == REPORT or name.startswith('reports/t196-native-ci/local-r3/')

def source_hashes():
    return {name: {'sha256': digest((ROOT/name).read_bytes()), 'bytes': (ROOT/name).stat().st_size} for name in FILES}

def snapshot():
    raw_status = git('status', '--porcelain=v1', '-z', '--untracked-files=all')
    entries = []
    original_files = {}
    fields = raw_status.split(b'\0')
    i = 0
    while i < len(fields):
        entry = fields[i]
        i += 1
        if not entry:
            continue
        state = entry[:2].decode('ascii')
        name = os.fsdecode(entry[3:])
        previous = None
        if 'R' in state or 'C' in state:
            previous = os.fsdecode(fields[i])
            i += 1
        if own_path(name):
            continue
        entries.append({'status': state, 'path': name, 'previousPath': previous})
        path = ROOT/name
        if path.is_symlink():
            original_files[name] = {'kind': 'symlink', 'target': os.readlink(path)}
        elif path.is_file():
            original_files[name] = {'kind': 'file', 'sha256': digest(path.read_bytes()), 'bytes': path.stat().st_size}
        else:
            original_files[name] = {'kind': 'directory' if path.is_dir() else 'absent'}
    index_name = git('rev-parse', '--git-path', 'index').decode().strip()
    index = pathlib.Path(index_name)
    if not index.is_absolute():
        index = ROOT/index
    return {
        'capturedAt': now(),
        'head': git('rev-parse', 'HEAD').decode().strip(),
        'branch': git('branch', '--show-current').decode().strip(),
        'indexSha256': digest(index.read_bytes()),
        'trackedDiffSha256': digest(git('diff', '--binary', '--no-ext-diff')),
        'stagedDiffSha256': digest(git('diff', '--cached', '--binary', '--no-ext-diff')),
        'statusExcludingT196': entries,
        'originalFiles': original_files,
        'sourceHashes': source_hashes(),
    }

def inside(unit, run_dir):
    started = time.monotonic()
    run_dir = pathlib.Path(run_dir)
    proof = {'startedAt': now(), 'unit': unit, 'pid': os.getpid(), 'uid': os.getuid(), 'gid': os.getgid(), 'cwd': os.getcwd()}
    try:
        lines = pathlib.Path('/proc/self/cgroup').read_text().splitlines()
        unified = [line.partition('0::')[2] for line in lines if line.startswith('0::')]
        if len(unified) != 1:
            raise RuntimeError('cgroup-v2-path-missing-or-ambiguous')
        relative = unified[0]
        cg = pathlib.Path('/sys/fs/cgroup') / relative.lstrip('/')
        proof['cgroupPath'] = relative
        proof['cgroupActual'] = {name: (cg/name).read_text().strip() for name in ['cpu.max', 'memory.max', 'memory.swap.max', 'pids.max']}
        props = ['CPUQuotaPerSecUSec', 'MemoryMax', 'MemorySwapMax', 'TasksMax', 'RuntimeMaxUSec', 'User', 'Group', 'ControlGroup', 'InvocationID']
        show_cmd = ['systemctl', 'show', unit] + ['--property='+name for name in props]
        show = subprocess.run(show_cmd, capture_output=True, text=True, timeout=10)
        proof['systemctl'] = {'argv': show_cmd, 'exitCode': show.returncode, 'stdout': show.stdout, 'stderr': show.stderr}
        if show.returncode != 0:
            raise RuntimeError('systemctl-show-resource-proof-failed')
        values = dict(line.split('=', 1) for line in show.stdout.splitlines() if '=' in line)
        cpu = proof['cgroupActual']['cpu.max'].split()
        lock_probe = {'requested': LOCK, 'resolved': str(pathlib.Path(LOCK).resolve()), 'held': False}
        with open(LOCK, 'rb') as lock_handle:
            try:
                fcntl.flock(lock_handle.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError:
                lock_probe['held'] = True
            else:
                fcntl.flock(lock_handle.fileno(), fcntl.LOCK_UN)
        proof['serialLock'] = lock_probe
        checks = {
            'cpu50Percent': cpu == ['50000', '100000'],
            'serialLockHeld': lock_probe['held'],
            'memory384MiB': proof['cgroupActual']['memory.max'] == '402653184',
            'swapZero': proof['cgroupActual']['memory.swap.max'] == '0',
            'tasks64': proof['cgroupActual']['pids.max'] == '64',
            'runtime90s': values.get('RuntimeMaxUSec') in ['1min 30s', '90s'],
            'configuredCpu50Percent': values.get('CPUQuotaPerSecUSec') == '500ms',
            'configuredMemory384MiB': values.get('MemoryMax') == '402653184',
            'configuredSwapZero': values.get('MemorySwapMax') == '0',
            'configuredTasks64': values.get('TasksMax') == '64',
            'uidNobody': os.getuid() == 65534 and values.get('User') == 'nobody',
            'gidNogroup': os.getgid() == 65534 and values.get('Group') == 'nogroup',
            'serviceCgroupMatches': relative == values.get('ControlGroup'),
            'unitMatchesCgroup': relative.endswith('/'+unit),
            'cwdMatches': pathlib.Path.cwd().resolve() == ROOT,
        }
        proof['checks'] = checks
        proof['memoryBefore'] = {name: (cg/name).read_text().strip() for name in ['memory.current', 'memory.events', 'pids.current', 'cpu.stat']}
        proof['verifiedBeforeAnyNodeCommand'] = all(checks.values())
        proof['verifiedAt'] = now()
        save(run_dir/'resource-proof.json', proof)
        if not all(checks.values()):
            raise RuntimeError('resource-proof-mismatch: '+','.join(key for key, ok in checks.items() if not ok))
        print('RESOURCE_PREFLIGHT_VERIFIED '+json.dumps(proof['cgroupActual']), flush=True)
        expected = json.loads((EVIDENCE/'preflight.json').read_text())['sourceHashesBefore']
        if source_hashes() != expected:
            raise RuntimeError('source-scope-changed-before-any-node-command')
        save(run_dir/'tested-source-hashes.json', {'capturedAt': now(), 'sourceHashes': expected, 'verifiedAfterResourceProof': True})
        version = subprocess.run(['node', '--version'], capture_output=True, text=True, timeout=5)
        runtime = {'platform': platform.platform(), 'python': sys.version, 'node': {'exitCode': version.returncode, 'stdout': version.stdout, 'stderr': version.stderr}, 'nodePath': shutil.which('node')}
        save(run_dir/'runtime-versions.json', runtime)
        if version.returncode != 0:
            raise RuntimeError('node-version-failed')
        results = []
        summary = {'status': 'in-progress', 'startedAt': now(), 'commands': results, 'suiteCounts': None}
        for number, command in enumerate(COMMANDS, 1):
            if source_hashes() != expected:
                raise RuntimeError('source-scope-changed-before-command-'+str(number))
            stamp = time.monotonic()
            relative_log = f'{number:02d}-command.log'
            print('RUN '+shlex.join(command), flush=True)
            with (run_dir/relative_log).open('wb') as output:
                output.write(('$ '+shlex.join(command)+'\n').encode())
                output.flush()
                completed = subprocess.run(command, cwd=ROOT, stdout=output, stderr=subprocess.STDOUT)
            result = {'number': number, 'argv': command, 'exitCode': completed.returncode, 'durationSeconds': round(time.monotonic()-stamp, 6), 'log': relative_log}
            results.append(result)
            print('EXIT '+str(completed.returncode)+' '+relative_log, flush=True)
            if number == len(COMMANDS):
                text = (run_dir/relative_log).read_text(errors='replace')
                counts = {key: int(count) for key, count in re.findall(r'^[#ℹ] (tests|suites|pass|fail|cancelled|skipped|todo) (\d+)\s*$', text, flags=re.MULTILINE)}
                summary['suiteCounts'] = counts
            if completed.returncode != 0:
                summary['status'] = 'command-failed'
                summary['notRunCommands'] = COMMANDS[number:]
                summary['finishedAt'] = now()
                summary['durationSeconds'] = round(time.monotonic()-started, 6)
                save(run_dir/'test-results.json', summary)
                return completed.returncode if completed.returncode > 0 else 1
            save(run_dir/'test-results.json', summary)
        if source_hashes() != expected:
            raise RuntimeError('source-scope-changed-after-test-commands')
        summary['sourceHashesVerifiedAfterTests'] = True
        summary['status'] = 'passed'
        summary['notRunCommands'] = []
        summary['finishedAt'] = now()
        summary['durationSeconds'] = round(time.monotonic()-started, 6)
        summary['resourceAfter'] = {name: (cg/name).read_text().strip() for name in ['memory.current', 'memory.peak', 'memory.events', 'pids.current', 'cpu.stat']}
        save(run_dir/'test-results.json', summary)
        print('ROUND_COMPLETED '+json.dumps(summary['suiteCounts']), flush=True)
        return 0
    except Exception as error:
        failure = {'status': 'preflight-refused' if not proof.get('verifiedBeforeAnyNodeCommand') else 'runner-error', 'finishedAt': now(), 'errorType': type(error).__name__, 'error': str(error), 'traceback': traceback.format_exc(), 'testsStarted': (run_dir/'test-results.json').exists()}
        save(run_dir/'refusal.json', failure)
        print(json.dumps(failure), flush=True)
        return 78

def outside():
    unique = datetime.datetime.now(datetime.timezone.utc).strftime('%Y%m%dT%H%M%SZ')+'-'+uuid.uuid4().hex[:8]
    unit = 't196-local-r3-'+unique+'.service'
    run_dir = EVIDENCE/('run-'+unique)
    run_dir.mkdir()
    run_dir.chmod(0o755)
    os.chown(run_dir, 65534, 65534)
    before = snapshot()
    save(run_dir/'before-tests.json', before)
    preflight = json.loads((EVIDENCE/'preflight.json').read_text())
    if before['sourceHashes'] != preflight['sourceHashesBefore']:
        save(run_dir/'launch-result.json', {'status': 'preflight-refused', 'reason': 'source-hashes-changed-since-initial-snapshot', 'testsStarted': False, 'wrapperExitCode': 86, 'before': before})
        print('PREFLIGHT_REFUSED source-hashes-changed-since-initial-snapshot')
        return 86
    props = ['CPUQuota=50%', 'MemoryMax=384M', 'MemorySwapMax=0', 'TasksMax=64', 'RuntimeMaxSec=90', 'User=nobody', 'Group=nogroup', 'WorkingDirectory='+str(ROOT)]
    command = ['flock', '-w', '15', '-E', '75', LOCK, 'systemd-run', '--quiet', '--wait', '--pipe', '--collect', '--unit='+unit]
    for prop in props:
        command.extend(['--property', prop])
    command.extend(['/usr/bin/python3', str(SCRIPT), '--inside', unit, str(run_dir)])
    launch = {'startedAt': now(), 'unit': unit, 'runDirectory': str(run_dir.relative_to(ROOT)), 'cwd': str(ROOT), 'lockRequested': LOCK, 'lockResolved': str(pathlib.Path(LOCK).resolve()), 'argv': command, 'properties': props, 'runnerSha256': digest(SCRIPT.read_bytes())}
    save(run_dir/'launch.json', launch)
    print('LAUNCH '+shlex.join(command), flush=True)
    try:
        result = subprocess.run(command, cwd=ROOT, capture_output=True, timeout=120)
        output = result.stdout + result.stderr
        exit_code = result.returncode
    except subprocess.TimeoutExpired as error:
        output = (error.stdout or b'') + (error.stderr or b'')
        # Only this runner's own unique unit may be stopped after manager timeout.
        stop = subprocess.run(['systemctl', 'stop', unit], capture_output=True, timeout=15)
        output += b'\nOUTER_TIMEOUT\n' + stop.stdout + stop.stderr
        exit_code = 124
    (run_dir/'wrapper.log').write_bytes(output)
    after = snapshot()
    save(run_dir/'after-tests.json', after)
    compared = ['head', 'branch', 'indexSha256', 'trackedDiffSha256', 'stagedDiffSha256', 'statusExcludingT196', 'originalFiles', 'sourceHashes']
    unchanged = {key: before[key] == after[key] for key in compared}
    unchanged['sourceHashesMatchInitialPreflight'] = preflight['sourceHashesBefore'] == after['sourceHashes']
    # A parent-owned commit may change HEAD/index/status with identical working bytes.
    # Verify every previously changed/untracked file separately in that case.
    preserved_bytes = {}
    for name, identity in before['originalFiles'].items():
        path = ROOT/name
        if path.is_symlink():
            current = {'kind': 'symlink', 'target': os.readlink(path)}
        elif path.is_file():
            current = {'kind': 'file', 'sha256': digest(path.read_bytes()), 'bytes': path.stat().st_size}
        else:
            current = {'kind': 'directory' if path.is_dir() else 'absent'}
        preserved_bytes[name] = current == identity
    content_preserved = unchanged['branch'] and unchanged['sourceHashes'] and unchanged['sourceHashesMatchInitialPreflight'] and all(preserved_bytes.values())
    strict_preserved = all(unchanged.values())
    parent_same_bytes_commit = before['head'] != after['head'] and content_preserved
    preservation_passed = strict_preserved
    final_exit = exit_code if exit_code else (0 if preservation_passed else 86)
    launch.update({'finishedAt': now(), 'wrapperExitCode': exit_code, 'finalExitCode': final_exit, 'unchanged': unchanged, 'preservedOriginalFileBytes': preserved_bytes, 'sameBytesParentCommitObserved': parent_same_bytes_commit, 'preservationPassed': preservation_passed, 'headBefore': before['head'], 'headAfter': after['head']})
    save(run_dir/'launch-result.json', launch)
    print(output.decode(errors='replace'), end='')
    print('WRAPPER_EXIT='+str(exit_code))
    print('PRESERVATION='+json.dumps(unchanged))
    print('RUN_DIRECTORY='+str(run_dir.relative_to(ROOT)))
    return final_exit

if __name__ == '__main__':
    sys.exit(inside(sys.argv[2], sys.argv[3]) if len(sys.argv) > 1 and sys.argv[1] == '--inside' else outside())
