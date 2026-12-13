import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { createServer } from 'vite';

let vite;
let enroll;
let downloads;

before(async () => {
    globalThis.window = {
        location: { href: 'https://et.heue.top/#/h', origin: 'https://et.heue.top' },
        apiMeta: { api_host: '' },
        addEventListener: () => {},
        removeEventListener: () => {},
        matchMedia: () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }),
        localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
    };
    if (!globalThis.localStorage) {
        globalThis.localStorage = globalThis.window.localStorage;
    }
    vite = await createServer({
        server: { middlewareMode: true },
        appType: 'custom',
        logLevel: 'silent',
    });
    enroll = await vite.ssrLoadModule('/src/modules/enroll.ts');
    downloads = await vite.ssrLoadModule('/src/modules/downloads.ts');
});

after(async () => {
    await vite?.close();
});

const baseInfo = (overrides = {}) => ({
    username: 'alice',
    config_server_protocol: 'udp',
    config_server_port: 22020,
    config_server_host: null,
    webhook_auth: false,
    ...overrides,
});

test('enrollEndpoint preserves full wss/ws path and omits default config_server_port', () => {
    assert.equal(
        enroll.enrollEndpoint(baseInfo({ config_server_host: 'wss://et.heue.top/ws/gate-99' })),
        'wss://et.heue.top/ws/gate-99',
    );
    assert.equal(
        enroll.enrollUrl(baseInfo({ config_server_host: 'wss://et.heue.top/ws/gate-99/' })),
        'wss://et.heue.top/ws/gate-99/alice',
    );
    assert.equal(
        enroll.enrollUrl(baseInfo({ config_server_host: 'ws://et.internal/ws/gate' })),
        'ws://et.internal/ws/gate/alice',
    );
    assert.equal(
        enroll.enrollUrl(baseInfo({ config_server_host: 'wss://et.heue.top:8443/ws/gate' })),
        'wss://et.heue.top:8443/ws/gate/alice',
    );
    assert.equal(
        enroll.enrollUrl(baseInfo({ config_server_host: 'ws://[2001:db8::1]:9000/ws/gate' })),
        'ws://[2001:db8::1]:9000/ws/gate/alice',
    );
});

test('enrollEndpoint preserves udp, tcp, bare-host and fallback API hostname behavior', () => {
    assert.equal(
        enroll.enrollUrl(baseInfo({ config_server_host: 'et.example.com' })),
        'udp://et.example.com:22020/alice',
    );
    assert.equal(
        enroll.enrollUrl(baseInfo({ config_server_host: 'et.example.com:8443' })),
        'udp://et.example.com:8443/alice',
    );
    assert.equal(
        enroll.enrollUrl(baseInfo({ config_server_host: 'udp://et.example.com' })),
        'udp://et.example.com:22020/alice',
    );
    assert.equal(
        enroll.enrollUrl(baseInfo({ config_server_host: 'tcp://et.example.com:11010' })),
        'tcp://et.example.com:11010/alice',
    );
    assert.equal(
        enroll.enrollUrl(baseInfo({ config_server_host: null }), {
            apiBase: 'https://api.example.test:8443/',
            origin: 'http://127.0.0.1:5198/',
        }),
        'udp://api.example.test:22020/alice',
    );
    assert.equal(
        enroll.enrollUrl(baseInfo({ config_server_host: null }), {
            apiBase: '.',
            origin: 'http://127.0.0.1:5198/',
        }),
        'udp://127.0.0.1:22020/alice',
    );
});

const INSTALL_LINUX_SUPPORTED_FLAGS = new Set([
    '--version',
    '--web-url',
    '--base-url',
    '--hostname',
    '--machine-id',
    '--rpc-portal',
]);

// Parse a single POSIX shell command string into argv tokens (supports single-quoted
// segments and escaped quotes `'...'` / `'\''` as emitted by shellQuote).
function splitPosixWords(input) {
    const tokens = [];
    let current = '';
    let inToken = false;
    let inSingleQuote = false;
    for (let i = 0; i < input.length; i++) {
        const ch = input[i];
        if (inSingleQuote) {
            if (ch === '\'') {
                inSingleQuote = false;
            } else {
                current += ch;
            }
            continue;
        }
        if (ch === '\'') {
            inSingleQuote = true;
            inToken = true;
        } else if (ch === '\\' && i + 1 < input.length) {
            current += input[++i];
            inToken = true;
        } else if (/\s/.test(ch)) {
            if (inToken) {
                tokens.push(current);
                current = '';
                inToken = false;
            }
        } else {
            current += ch;
            inToken = true;
        }
    }
    assert.equal(inSingleQuote, false, `unterminated single quote in: ${input}`);
    if (inToken) tokens.push(current);
    return tokens;
}

function extractInstallerFlags(command) {
    const marker = '| sudo bash -s -- ';
    const idx = command.indexOf(marker);
    assert.notEqual(idx, -1, `expected "${marker}" in: ${command}`);
    const argv = splitPosixWords(command.slice(idx + marker.length));
    const flags = [];
    for (let i = 0; i < argv.length; i += 2) {
        assert.ok(argv[i].startsWith('--'), `expected flag at index ${i} in ${JSON.stringify(argv)}`);
        assert.ok(i + 1 < argv.length && argv[i + 1].length > 0, `expected value after ${argv[i]}`);
        flags.push(argv[i]);
    }
    return { argv, flags };
}

test('enrollCommand, enrollQrUri and linuxInstallCommand produce contract-compliant outputs', () => {
    const info = baseInfo({ config_server_host: 'wss://et.heue.top/ws/gate-99' });
    assert.equal(
        enroll.enrollCommand(info),
        'easytier-core --config-server wss://et.heue.top/ws/gate-99/alice --secure-mode true',
    );
    assert.equal(
        enroll.enrollQrUri(info, true),
        'easytier://enroll?url=wss%3A%2F%2Fet.heue.top%2Fws%2Fgate-99%2Falice&secure=1',
    );
    assert.equal(
        enroll.enrollQrUri(info, false),
        'easytier://enroll?url=wss%3A%2F%2Fet.heue.top%2Fws%2Fgate-99%2Falice&secure=0',
    );

    const noEnrollCmd = enroll.linuxInstallCommand('https://et.heue.top/releases/scripts/install-linux.sh');
    assert.equal(
        noEnrollCmd,
        'curl -fsSL https://et.heue.top/releases/scripts/install-linux.sh | sudo bash -s -- --version latest',
    );

    const enrollLatestCmd = enroll.linuxInstallCommand(
        'https://et.heue.top/releases/scripts/install-linux.sh',
        'wss://et.heue.top/ws/gate-99/alice',
    );
    assert.equal(
        enrollLatestCmd,
        'curl -fsSL https://et.heue.top/releases/scripts/install-linux.sh | sudo bash -s -- --version latest --web-url wss://et.heue.top/ws/gate-99/alice',
    );

    const pinnedVersionCmd = enroll.linuxInstallCommand(
        'https://et.heue.top/releases/scripts/install-linux.sh',
        'wss://et.heue.top/ws/gate-99/alice',
        'v2.7.1',
    );
    assert.equal(
        pinnedVersionCmd,
        'curl -fsSL https://et.heue.top/releases/scripts/install-linux.sh | sudo bash -s -- --version v2.7.1 --web-url wss://et.heue.top/ws/gate-99/alice',
    );

    const pinnedOnlyCmd = enroll.linuxInstallCommand(
        'https://et.heue.top/releases/scripts/install-linux.sh',
        null,
        'v2.7.1',
    );
    assert.equal(
        pinnedOnlyCmd,
        'curl -fsSL https://et.heue.top/releases/scripts/install-linux.sh | sudo bash -s -- --version v2.7.1',
    );

    // Cross-check every emitted flag against install-linux.sh's supported CLI contract.
    for (const cmd of [noEnrollCmd, enrollLatestCmd, pinnedVersionCmd, pinnedOnlyCmd]) {
        const { flags } = extractInstallerFlags(cmd);
        assert.ok(flags.includes('--version'), `expected --version in: ${cmd}`);
        for (const flag of flags) {
            assert.ok(
                INSTALL_LINUX_SUPPORTED_FLAGS.has(flag),
                `unsupported install-linux.sh flag ${flag} in: ${cmd}`,
            );
        }
        assert.equal(cmd.includes('--config-server'), false);
        assert.equal(cmd.includes('--secure-mode'), false);
    }
});

test('enrollUrl percent-encodes reserved and non-ASCII usernames once and commands shell-quote unsafe URLs', () => {
    const cases = [
        ['a/b', 'a%2Fb'],
        ['a?b', 'a%3Fb'],
        ['a#b', 'a%23b'],
        ['100%', '100%25'],
        ["o'brien", 'o%27brien'],
        ['al ice', 'al%20ice'],
        ['用户/测试', '%E7%94%A8%E6%88%B7%2F%E6%B5%8B%E8%AF%95'],
    ];

    for (const [username, encodedSegment] of cases) {
        const info = baseInfo({
            username,
            config_server_host: 'wss://et.heue.top/ws/gate-99',
        });
        const url = enroll.enrollUrl(info);
        assert.equal(url, `wss://et.heue.top/ws/gate-99/${encodedSegment}`);

        const parsed = new URL(url);
        assert.equal(parsed.search, '', `query leaked for username ${username}`);
        assert.equal(parsed.hash, '', `fragment leaked for username ${username}`);
        const segments = parsed.pathname.split('/');
        assert.deepEqual(segments, ['', 'ws', 'gate-99', encodedSegment]);
        assert.equal(decodeURIComponent(segments.at(-1)), username);

        const cliWords = splitPosixWords(enroll.enrollCommand(info));
        assert.deepEqual(cliWords, ['easytier-core', '--config-server', url, '--secure-mode', 'true']);

        const linuxCmd = enroll.linuxInstallCommand(
            'https://et.heue.top/releases/scripts/install-linux.sh',
            url,
            'latest',
        );
        const { argv } = extractInstallerFlags(linuxCmd);
        assert.deepEqual(argv, ['--version', 'latest', '--web-url', url]);
    }

    // URLs containing POSIX shell metacharacters (single quotes, spaces, ?, &, $, brackets)
    // must be single-quoted with safe quote escaping so shells pass the exact literal URL.
    const trickyScriptUrl = "https://et.heue.top/releases/install-linux.sh?token=a'b&v=$HOME";
    const trickyServerUrl = "wss://et.heue.top/ws/gate'1?k=v&x=$USER/al%20ice";
    const quotedLinuxCmd = enroll.linuxInstallCommand(trickyScriptUrl, trickyServerUrl, 'v2.7.1');
    const [curlSegment, bashSegment] = quotedLinuxCmd.split(' | ');
    assert.deepEqual(splitPosixWords(curlSegment), ['curl', '-fsSL', trickyScriptUrl]);
    assert.deepEqual(splitPosixWords(bashSegment), [
        'sudo', 'bash', '-s', '--', '--version', 'v2.7.1', '--web-url', trickyServerUrl,
    ]);

    const ipv6Info = baseInfo({ config_server_host: 'ws://[2001:db8::1]:9000/ws/gate' });
    const ipv6Cmd = enroll.enrollCommand(ipv6Info);
    assert.equal(
        ipv6Cmd,
        "easytier-core --config-server 'ws://[2001:db8::1]:9000/ws/gate/alice' --secure-mode true",
    );
    assert.deepEqual(splitPosixWords(ipv6Cmd), [
        'easytier-core', '--config-server', 'ws://[2001:db8::1]:9000/ws/gate/alice', '--secure-mode', 'true',
    ]);
});

test('downloads helpers resolve URLs, detect platforms, format sizes and validate manifests', () => {
    assert.equal(downloads.manifestUrlFor(null), '/releases/manifest.json');
    assert.equal(downloads.manifestUrlFor('https://dl.heue.top/releases/'), 'https://dl.heue.top/releases/manifest.json');
    assert.equal(downloads.browseReleasesUrlFor('/'), '/');
    assert.equal(
        downloads.resolveReleaseAssetUrl('v2.4.5/easytier-windows.zip', '/releases', 'https://et.heue.top'),
        'https://et.heue.top/releases/v2.4.5/easytier-windows.zip',
    );
    assert.equal(
        downloads.resolveReleaseAssetUrl('/releases/v2.4.5/app.apk', '/releases', 'https://et.heue.top'),
        'https://et.heue.top/releases/v2.4.5/app.apk',
    );
    assert.equal(
        downloads.resolveReleaseAssetUrl('https://cdn.example.com/app.apk', '/releases', 'https://et.heue.top'),
        'https://cdn.example.com/app.apk',
    );
    assert.equal(
        downloads.resolveLinuxInstallScriptUrl(null, '/releases', 'https://et.heue.top'),
        'https://et.heue.top/releases/scripts/install-linux.sh',
    );
    assert.equal(downloads.detectPlatform('Mozilla/5.0 (Windows NT 10.0; Win64; x64)', 'Win32'), 'windows');
    assert.equal(downloads.detectPlatform('Mozilla/5.0 (Linux; Android 14)', 'Linux armv8l'), 'android');
    assert.equal(downloads.detectPlatform('Mozilla/5.0 (X11; Linux x86_64)', 'Linux x86_64'), 'linux');
    assert.equal(downloads.detectPlatform('Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0)', 'MacIntel'), 'other');
    assert.equal(downloads.formatBytes(512), '512 B');
    assert.equal(downloads.formatBytes(1536), '1.5 KB');
    assert.equal(downloads.formatBytes(25 * 1024 * 1024), '25.0 MB');
    assert.equal(downloads.formatBytes(-1), '—');
    assert.equal(downloads.isValidManifest({ schema_version: 1, version: '2.4.5', artifacts: [] }), true);
    assert.equal(downloads.isValidManifest({ schema_version: 2, version: '2.4.5', artifacts: [] }), false);
    assert.equal(downloads.isValidManifest(null), false);
});
