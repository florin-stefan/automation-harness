import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync, readlinkSync } from 'node:fs';

const options = { encoding: 'utf8', timeout: 3500, stdio: ['ignore', 'pipe', 'ignore'] };
const unique = urls => [...new Set(urls)];
const ipv4 = port => 'http://127.0.0.1:' + port;
const ipv6 = port => 'http://[::1]:' + port;

function onLinux(group) {
  const rows = execFileSync('ps', ['-eo','pid=,pgid='], options).trim().split('\n');
  const sockets = new Set();
  for (const row of rows) {
    const [pid, pgid] = row.trim().split(/\s+/);
    if (Number(pgid) !== group) continue;
    try {
      for (const fd of readdirSync('/proc/' + pid + '/fd')) {
        try {
          const inode = /^socket:\[(\d+)\]$/.exec(readlinkSync('/proc/' + pid + '/fd/' + fd))?.[1];
          if (inode) sockets.add(inode);
        } catch { /* descriptor closed */ }
      }
    } catch { /* process exited */ }
  }
  const endpoints = [];
  for (const [file, addresses, format] of [
    ['tcp', ['00000000','0100007F'], ipv4],
    ['tcp6',['00000000000000000000000000000000','00000000000000000000000001000000'], ipv6],
  ]) {
    let contents;
    try { contents = readFileSync('/proc/net/' + file, 'utf8'); } catch { continue; }
    for (const line of contents.trim().split('\n').slice(1)) {
      const fields = line.trim().split(/\s+/);
      if (fields[3] !== '0A' || !sockets.has(fields[9])) continue;
      const [address, port] = fields[1].split(':');
      if (addresses.includes(address)) endpoints.push(format(parseInt(port, 16)));
    }
  }
  return endpoints;
}

function onWindows(root) {
  const script = `
    $seen = @(${root})
    $list = Get-CimInstance Win32_Process
    do {
      $old = $seen.Count
      $seen = @($seen + @($list | Where-Object { $_.ParentProcessId -in $seen } | ForEach-Object ProcessId) | Sort-Object -Unique)
    } while ($old -ne $seen.Count)
    Get-NetTCPConnection -State Listen | Where-Object { $_.OwningProcess -in $seen } | ForEach-Object { "$($_.LocalAddress) $($_.LocalPort)" }
  `;
  const lines = execFileSync('powershell.exe', ['-NoProfile','-NonInteractive','-Command',script], options).split(/\r?\n/);
  return lines.flatMap(line => {
    const [address, port] = line.trim().split(/\s+/);
    if (['127.0.0.1','0.0.0.0'].includes(address)) return [ipv4(port)];
    if (['::','::1'].includes(address)) return [ipv6(port)];
    return [];
  });
}

export function listenerURLs(pid) {
  try {
    if (process.platform === 'linux') return unique(onLinux(pid));
    if (process.platform === 'win32') return unique(onWindows(pid));
    const sockets = execFileSync('/usr/sbin/lsof', ['-nP','-a','-g',String(pid),'-iTCP','-sTCP:LISTEN','-Fn'], options);
    return unique(sockets.split('\n').flatMap(line => {
      const match = /^n(127\.0\.0\.1|\*|\[::1\]|\[::\]|0\.0\.0\.0):(\d+)$/.exec(line);
      return match ? [(match[1].startsWith('[') ? ipv6 : ipv4)(match[2])] : [];
    }));
  } catch { return []; }
}
