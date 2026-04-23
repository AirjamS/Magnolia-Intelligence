import json
import requests
import time
from bs4 import BeautifulSoup
import re
import os

# ═════════════════════════════════════════════════════════════════════════════
# Mississippi Grant Research Engine — Self-Healing Link Scout
# This script audits the MS_FOUNDATIONS database and auto-repairs broken links.
# ═════════════════════════════════════════════════════════════════════════════

class SelfHealingScout:
    def __init__(self, js_file):
        self.js_file = js_file
        self.headers = {
            'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/91.0.4472.124 Safari/537.36'
        }

    def load_foundations(self):
        """Extracts the array logic from the JS file using regex."""
        with open(self.js_file, 'r') as f:
            content = f.read()
        
        # Find the array content between [...]
        match = re.search(r'const MS_FOUNDATIONS = \[(.*)\];', content, re.DOTALL)
        if not match:
            print("❌ Could not find MS_FOUNDATIONS array in JS file.")
            return None, content

        # Note: We don't parse as JSON because the JS file isn't strict JSON (commas, unquoted keys, etc.)
        # Instead, we will process it as a list of strings/objects
        return match.group(1), content

    def check_link(self, url):
        """Verifies if a link is still alive."""
        if not url or not url.startswith('http'):
            return False, 0
        try:
            # We use a short timeout and allow redirects
            response = requests.head(url, headers=self.headers, timeout=5, allow_redirects=True)
            return response.status_code == 200, response.status_code
        except:
            return False, 0

    def scout_new_link(self, base_url):
        """Crawls a domain to find a better 'Grants' or 'Apply' page."""
        if not base_url or 'facebook.com' in base_url:
            return None

        print(f"   🔍 Crawling domain: {base_url}...")
        try:
            response = requests.get(base_url, headers=self.headers, timeout=10)
            soup = BeautifulSoup(response.text, 'html.parser')
            links = soup.find_all('a', href=True)
            
            # High priority candidates
            candidates = []
            for link in links:
                text = link.text.lower()
                href = link['href'].lower()
                
                # Direct matches
                if any(kw in text for kw in ['apply now', 'grant portal', 'submit proposal']):
                    full = href if href.startswith('http') else base_url.rstrip('/') + '/' + href.lstrip('/')
                    return full
                
                # Categorical matches
                if any(kw in text for kw in ['grants', 'apply', 'foundation', 'giving']):
                    full = href if href.startswith('http') else base_url.rstrip('/') + '/' + href.lstrip('/')
                    candidates.append(full)
            
            return candidates[0] if candidates else None
        except:
            return None

    def repair_cycle(self):
        print("🚀 Starting Mississippi Foundation Self-Healing Cycle...")
        array_str, full_content = self.load_foundations()
        if not array_str: return

        # Extract individual objects (approximate by ID)
        objects = re.split(r'\},?\s*\{', array_str)
        repaired_count = 0
        broken_found = 0

        for i, obj in enumerate(objects):
            # Extract name for logging
            name_match = re.search(r'name:\s*"(.*?)"', obj)
            url_match = re.search(r'applyUrl:\s*"(.*?)"', obj)
            site_match = re.search(r'website:\s*"(.*?)"', obj)

            if not name_match or not url_match: continue
            
            name = name_match.group(1)
            url = url_match.group(1)
            site = site_match.group(1) if site_match else None

            print(f"📋 Checking: {name}")
            is_ok, status = self.check_link(url)
            
            if not is_ok:
                broken_found += 1
                print(f"   ❌ Broken Link Detect (Status {status}): {url}")
                
                new_link = self.scout_new_link(site or url)
                if new_link and new_link != url:
                    print(f"   ✅ Auto-Repair Found: {new_link}")
                    # Replace in the specific object string
                    objects[i] = obj.replace(url, new_link)
                    repaired_count += 1
                else:
                    print(f"   ⚠️  Could not auto-repair. Manual check needed.")

        # Reassemble
        new_array_str = "}, {".join(objects)
        # Final safety check: if we somehow mangled the closing brace of the last item
        if not new_array_str.strip().endswith('}'):
            new_array_str += ' }'

        new_full_content = re.sub(r'const MS_FOUNDATIONS = \[.*?\];', f'const MS_FOUNDATIONS = [{new_array_str}];', full_content, flags=re.DOTALL)

        with open(self.js_file, 'w') as f:
            f.write(new_full_content)

        print(f"\n✨ Healing Cycle Complete!")
        print(f"   - Broken Links Found: {broken_found}")
        print(f"   - Auto-Repaired: {repaired_count}")
        print(f"   - Needs Manual Review: {broken_found - repaired_count}")

if __name__ == "__main__":
    scout = SelfHealingScout('ms-foundations.js')
    scout.repair_cycle()
