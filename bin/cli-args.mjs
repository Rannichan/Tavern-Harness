/**
 * 解析 CLI 参数。单独成模块，便于对 `--host=value` 等写法做回归测试。
 */
export function parseCliArgs(args) {
  let open = true;
  let port;
  let host = '0.0.0.0';
  let workspace;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--no-open') open = false;
    else if (a === '--open') open = true;
    else if (a === '--port') port = Number(args[++i]);
    else if (a.startsWith('--port=')) port = Number(a.slice('--port='.length));
    else if (a === '--host') host = args[++i];
    else if (a.startsWith('--host=')) host = a.slice('--host='.length);
    else if (a === '--workspace') workspace = args[++i];
    else if (a.startsWith('--workspace=')) workspace = a.slice('--workspace='.length);
  }
  return { open, port, host, workspace };
}
