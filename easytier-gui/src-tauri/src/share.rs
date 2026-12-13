use std::time::Duration;

const MAX_SHARE_BYTES: usize = 256 * 1024;

fn share_endpoint(raw: &str) -> Result<url::Url, &'static str> {
    let url = url::Url::parse(raw).map_err(|_| "Invalid share URL")?;
    if !matches!(url.scheme(), "http" | "https")
        || !url.has_host()
        || !raw
            .split_once("://")
            .is_some_and(|(scheme, _)| scheme.eq_ignore_ascii_case(url.scheme()))
        || raw.contains(['\t', '\r', '\n'])
    {
        return Err("Expected an HTTP or HTTPS share URL");
    }
    // Check before URL normalization can erase a parent segment or convert a backslash.
    let path = raw
        .split(['?', '#'])
        .next()
        .unwrap_or_default()
        .to_ascii_lowercase();
    if path.contains('\\')
        || path.contains("%2f")
        || path.contains("%5c")
        || path
            .replace("%2e", ".")
            .split('/')
            .any(|segment| segment == "..")
    {
        return Err("Invalid share path");
    }
    let path = url.path().strip_suffix('/').unwrap_or(url.path());
    let (_, code) = path
        .rsplit_once("/api/v1/shares/")
        .ok_or("Expected a share endpoint")?;
    if code.is_empty() || code.contains('/') {
        return Err("Expected a single share code");
    }
    // Decode whitespace while preserving literal '+' and '&' in the path segment.
    let field = format!("code={}", code.replace('+', "%2B").replace('&', "%26"));
    if url::form_urlencoded::parse(field.as_bytes()).any(|(_, value)| value.trim().is_empty()) {
        return Err("Empty share code");
    }
    Ok(url)
}

#[tauri::command]
pub async fn fetch_share_payload(url: String) -> Result<serde_json::Value, String> {
    let url = share_endpoint(&url)?;
    easytier::utils::init_crypto_provider();
    let client = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(15))
        .build()
        .map_err(|e| e.to_string())?;
    let mut response = client
        .get(url)
        .send()
        .await
        .map_err(|e| e.without_url().to_string())?;
    let status = response.status();
    if !status.is_success() {
        return Err(format!("Share request failed: HTTP {status}"));
    }

    // Enforce the cap while reading, including chunked responses without Content-Length.
    let mut body = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|e| e.without_url().to_string())?
    {
        if chunk.len() > MAX_SHARE_BYTES - body.len() {
            return Err("Share exceeds 256 KiB".into());
        }
        body.extend_from_slice(&chunk);
    }
    serde_json::from_slice(&body).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::fetch_share_payload;
    use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
    use tokio::net::TcpListener;

    #[test]
    fn rejects_non_share_urls_before_connecting() {
        for url in [
            "file:///api/v1/shares/abc",
            "http://127.0.0.1/admin",
            "http://127.0.0.1/api/v1/shares/",
            "http://127.0.0.1/api/v1/shares/%20",
            "http://127.0.0.1/api/v1/shares/a/b",
            "http://127.0.0.1/api/v1/shares/a%2Fb",
            "http://127.0.0.1/prefix/../api/v1/shares/abc",
            "http://127.0.0.1/prefix/%2e%2e/api/v1/shares/abc",
        ] {
            assert!(super::share_endpoint(url).is_err(), "{url}");
        }
    }

    async fn respond(listener: &TcpListener, status: &str, body: &[u8]) {
        let (mut socket, _) = listener.accept().await.unwrap();
        let mut lines = BufReader::new(&mut socket).lines();
        while let Some(line) = lines.next_line().await.unwrap() {
            if line.is_empty() {
                break;
            }
        }
        let headers = format!("HTTP/1.1 {status}\r\nConnection: close\r\n\r\n");
        socket.write_all(headers.as_bytes()).await.unwrap();
        socket.write_all(body).await.unwrap();
    }

    #[tokio::test]
    async fn rejects_redirect_without_requesting_target() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!(
            "http://{}/api/v1/shares/test",
            listener.local_addr().unwrap()
        );
        let server = async {
            respond(&listener, "302 Found\r\nLocation: /admin", b"{}").await;
            listener.accept().await.unwrap()
        };
        tokio::select! {
            _ = server => panic!("the client followed the redirect"),
            result = fetch_share_payload(url) => assert!(result.unwrap_err().contains("302")),
        }
    }

    #[tokio::test]
    async fn limits_json_even_without_content_length() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let payload = serde_json::json!({"kind": "config", "toml_config": "dhcp = true"});
        let mut body = payload.to_string().into_bytes();
        let server = tokio::spawn(async move {
            respond(&listener, "200 OK", &body).await;
            body.resize(256 * 1024, b' ');
            respond(&listener, "200 OK", &body).await;
            body.push(b' ');
            respond(&listener, "200 OK", &body).await;
        });
        for path in ["/api/v1/shares/test", "/prefix/api/v1/shares/test/?foo=1"] {
            assert_eq!(
                fetch_share_payload(format!("{base}{path}")).await.unwrap(),
                payload
            );
        }
        assert!(
            fetch_share_payload(format!("{base}/api/v1/shares/test"))
                .await
                .is_err()
        );
        server.await.unwrap();
    }
}
