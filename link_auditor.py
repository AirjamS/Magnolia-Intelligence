import re
import requests
import sys

# Script to audit all links in the MS Foundations database
def audit_links(file_path):
    print(f"🧐 Auditing links in {file_path}...")
    
    with open(file_path, 'r') as f:
        content = f.read()
    
    # Extract all URLs using regex
    urls = re.findall(r'applyUrl:\s*["\'](https?://[^"\']+)["\']', content)
    urls += re.findall(r'website:\s*["\'](https?://[^"\']+)["\']', content)
    
    unique_urls = list(set(urls))
    print(f"🔗 Found {len(unique_urls)} unique URLs to verify.")
    
    broken = []
    headers = {'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/91.0.4472.124 Safari/537.36'}

    for url in unique_urls:
        try:
            # We use a HEAD request for speed, falling back to GET if HEAD isn't allowed
            response = requests.head(url, headers=headers, timeout=5, allow_redirects=True)
            if response.status_code >= 400:
                response = requests.get(url, headers=headers, timeout=5, allow_redirects=True)
            
            if response.status_code >= 400:
                print(f"❌ BROKEN [{response.status_code}]: {url}")
                broken.append((url, response.status_code))
            else:
                # Successfully verified
                pass
        except Exception as e:
            print(f"⚠️  ERROR [Connection]: {url} -> {str(e)}")
            broken.append((url, "Connection Error"))
            
    print("\n" + "="*50)
    if not broken:
        print("✅ ALL LINKS VERIFIED! Your database is 100% healthy.")
    else:
        print(f"❗ FOUND {len(broken)} ISSUES. Review the list above.")
    print("="*50)

if __name__ == "__main__":
    audit_links('ms-foundations.js')
