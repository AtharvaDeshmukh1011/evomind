set -e
out="${1:-site}"
rm -rf "$out"
mkdir -p "$out"
cp -r backend/evomind/api/static "$out/static"
sed 's#<head>#<head>\n<script>window.EVOMIND_STATIC = true;</script>#' backend/evomind/api/static/index.html > "$out/index.html"
grep -q "EVOMIND_STATIC = true" "$out/index.html"
