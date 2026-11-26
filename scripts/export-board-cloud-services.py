"""Export public cloud product names independently of the packaged SVG inventory."""

import argparse
from collections import Counter, defaultdict
from html.parser import HTMLParser
import json
from pathlib import Path
import re
import unicodedata
from urllib.parse import urljoin, urlsplit, urlunsplit
from urllib.request import Request, urlopen


SRC = Path(__file__).resolve().parents[1] / "desktop" / "ui" / "src"
OUTPUT = SRC / "boardCloudServices.json"
INDEXES = {
    "aws": "https://docs.aws.amazon.com/",
    "azure": "https://learn.microsoft.com/en-us/azure/",
    "gcp": "https://cloud.google.com/products",
    "oci": "https://docs.oracle.com/en-us/iaas/Content/home.htm",
}
HOSTS = {
    "aws": {"docs.aws.amazon.com", "aws.amazon.com"},
    "azure": {"learn.microsoft.com", "azure.microsoft.com"},
    "gcp": {"cloud.google.com", "docs.cloud.google.com", "firebase.google.com"},
    "oci": {"docs.oracle.com", "www.oracle.com"},
}
PREFIXES = {"azure": "Azure", "oci": "OCI"}
BRANDS = ("Azure ", "Microsoft ", "Windows ", "GitHub ", "Oracle ", "Autonomous ", "OCI ")
VOID = {"area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr"}
ABBREVIATION = re.compile(r"\s*\(([A-Z][A-Z0-9]{1,9})\)$")

# Entries here preserve common abbreviations, public product spellings and artwork exceptions.
# Keys are the title from the respective documentation index before any branding is added.
OVERRIDES = {
    ("aws", "Amazon Elastic Compute Cloud"): ("ec2", "Amazon EC2", ["EC2"], "amazon-ec2"),
    ("aws", "Amazon Simple Notification Service"): ("sns", "Amazon SNS", ["SNS"], "amazon-simple-notification-service"),
    ("aws", "Amazon Simple Queue Service"): ("sqs", "Amazon SQS", ["SQS", "AWS SQS"], "amazon-simple-queue-service"),
    ("aws", "Amazon Simple Storage Service"): ("s3", "Amazon S3", ["S3", "AWS S3"], "amazon-simple-storage-service"),
    ("aws", "Amazon Relational Database Service"): ("rds", "Amazon RDS", ["RDS", "AWS RDS"], "amazon-rds"),
    ("aws", "Amazon Virtual Private Cloud"): ("vpc", "Amazon VPC", ["AWS VPC"], "amazon-virtual-private-cloud"),
    ("aws", "Amazon DynamoDB"): ("dynamodb", "Amazon DynamoDB", ["DynamoDB", "AWS DynamoDB"], "amazon-dynamodb"),
    ("aws", "AWS Lambda"): ("lambda", "AWS Lambda", ["Lambda"], "aws-lambda"),
    ("azure", "Azure Blob Storage"): ("blob-storage", "Azure Blob Storage", ["Blob Storage"], "storage-accounts"),
    ("azure", "Azure Functions"): ("functions", "Azure Functions", ["Functions"], "function-apps"),
    ("azure", "Azure Kubernetes Service"): ("kubernetes-service", "Azure Kubernetes Service", ["AKS"], "kubernetes-services"),
    ("azure", "Azure SQL Database"): ("sql-database", "Azure SQL Database", ["SQL Database"], "sql-database"),
    ("azure", "Event Hubs"): ("event-hubs", "Azure Event Hubs", ["Event Hubs"], "event-hubs"),
    ("azure", "Azure Stream Analytics"): ("stream-analytics", "Azure Stream Analytics", ["Stream Analytics"], "stream-analytics-jobs"),
    ("gcp", "Google Kubernetes Engine"): ("kubernetes-engine", "Google Kubernetes Engine", ["GKE"], "legacy-google-kubernetes-engine"),
    ("gcp", "Pub/Sub"): ("pubsub", "Google Cloud Pub/Sub", ["Pub/Sub", "Google PubSub"], "legacy-pubsub"),
    ("gcp", "Dataflow"): ("dataflow", "Google Cloud Dataflow", ["Dataflow"], "legacy-dataflow"),
    ("gcp", "Cloud Storage"): ("cloud-storage", "Cloud Storage", ["Google Cloud Storage", "GCS"], "cloud-storage"),
    ("gcp", "Cloud Functions"): ("cloud-functions", "Cloud Run functions", ["Google Cloud Functions"], "legacy-cloud-functions"),
    ("oci", "AI Data Platform"): ("ai-data-platform", "Oracle AI Data Platform", ["AIDP", "AI Data Platform", "OCI AI Data Platform (AIDP)"], "ai-data-platform"),
    ("oci", "Analytics Cloud"): ("analytics-cloud", "Oracle Analytics Cloud", ["OAC", "Analytics Cloud"], "analytics-cloud"),
    ("oci", "Autonomous AI Database for Lakehouse"): ("autonomous-ai-lakehouse", "Autonomous AI Lakehouse", ["Oracle Autonomous AI Lakehouse", "Oracle AI Lakehouse", "lakehouse autónomo de IA"], "data-lakehouse"),
    ("oci", "Document Understanding"): ("document-understanding", "OCI Document Understanding", ["Document Understanding", "AI Document Understanding"], "document-understanding"),
    ("oci", "Events"): ("events", "OCI Events", ["Events", "Oracle Events", "Oracle Cloud Infrastructure Events"], "events"),
    ("oci", "Functions"): ("functions", "OCI Functions", ["Functions", "Oracle Functions", "OCI Function"], "functions"),
    ("oci", "Object Storage"): ("object-storage", "Oracle Cloud Infrastructure Object Storage", ["Object Storage", "OCI Object Storage", "Oracle Object Storage"], "object-storage"),
}
ICON_OVERRIDES = {
    ("aws", "Amazon Elastic File System"): "amazon-efs",
    ("azure", "Azure AI Search"): "cognitive-search",
    ("azure", "Azure API Management"): "api-management-services",
    ("azure", "Azure App Service"): "app-services",
    ("azure", "Azure Application Gateway"): "application-gateways",
    ("azure", "Azure Container Registry"): "container-registries",
    ("azure", "Azure Data Factory"): "data-factories",
    ("azure", "Azure Key Vault"): "key-vaults",
    ("azure", "Azure Load Balancer"): "load-balancers",
    ("azure", "Azure Virtual Network"): "virtual-networks",
    ("azure", "Azure Virtual Machines"): "virtual-machine",
    ("gcp", "API Gateway"): "legacy-cloud-api-gateway",
    ("oci", "OCI Connector Hub"): "service-connector-hub",
    ("oci", "OCI Kubernetes Engine"): "container-engine-for-kubernetes",
}
SOURCE_OVERRIDES = {
    ("oci", "Autonomous AI Database for Lakehouse"): "https://www.oracle.com/autonomous-database/autonomous-ai-lakehouse/",
}
EXCLUDED = {
    "aws": {"AWS Training and Certification", "AWS Professional Services"},
    "oci": {"Architecture", "Build Readiness", "Commercial Guide to Marketplace", "Marketplace Policies", "Using Marketplace"},
}


def clean(text):
    return " ".join(text.split())


class ProductIndex(HTMLParser):
    def __init__(self, provider):
        super().__init__()
        self.provider = provider
        self.capture_product = {
            "aws": self.capture_aws, "azure": self.capture_azure,
            "gcp": self.capture_gcp, "oci": self.capture_oci,
        }[provider]
        self.stack = []
        self.capture = None
        self.category = ""
        self.azure_categories = set()
        self.rows = []

    def in_container(self, key, value):
        return any(attrs.get(key) == value for _, attrs in self.stack)

    def handle_starttag(self, tag, attributes):
        if tag in VOID:
            return
        attrs = dict(attributes)
        self.stack.append((tag, attrs))
        if not self.capture:
            self.capture_product(tag, attrs)

    def capture_aws(self, tag, attrs):
        if not self.in_container("aria-labelledby", "products"):
            return
        href = attrs.get("href")
        if tag == "h3" and attrs.get("class") == "awsdocs-card-title":
            self.start()
        elif tag == "a" and href and re.fullmatch(r"/[a-z0-9-]+/", urlsplit(href).path):
            self.start(href)

    def capture_oci(self, tag, attrs):
        if not self.in_container("id", "Oracle_Cloud_Infrastructure"):
            return
        href = attrs.get("href")
        if tag == "h4":
            self.start()
        elif tag == "a" and href and self.category and any(t == "li" for t, _ in self.stack):
            self.start(href)

    def capture_azure(self, tag, attrs):
        href = attrs.get("href")
        if tag == "button" and attrs.get("data-facet") not in (None, "popular"):
            self.start()
        elif tag == "a" and href and "card-title" in attrs.get("class", "").split():
            facets = next((a["data-categories"] for _, a in reversed(self.stack) if "data-categories" in a), "")
            facets = facets.removeprefix("Popular")
            self.category = next((category for category in sorted(self.azure_categories, key=len, reverse=True)
                                  if facets.startswith(category)), "")
            if self.category:
                self.start(href)

    def capture_gcp(self, tag, attrs):
        if tag != "div" or "VnLQsc" not in attrs.get("class", "").split():
            return
        link = next((a for t, a in reversed(self.stack) if t == "a"), {})
        if link.get("track-metadata-position") == "nav - products" and (product_url := link.get("href")):
            # The first entry of a menu column labels its product family.
            heading = any(t == "ul" and a.get("ssk") == "1#0" for t, a in self.stack)
            self.start(None if heading else product_url)

    def handle_startendtag(self, tag, attrs):
        if tag not in VOID:
            self.handle_starttag(tag, attrs)
            self.handle_endtag(tag)

    def start(self, href=None):
        self.capture = (len(self.stack), href, [])

    def handle_data(self, data):
        if self.capture:
            self.capture[2].append(data)

    def handle_endtag(self, tag):
        target = next((i for i in range(len(self.stack) - 1, -1, -1) if self.stack[i][0] == tag), None)
        if target is None:
            return
        del self.stack[target:]
        if self.capture and target < self.capture[0]:
            _, href, parts = self.capture
            name = clean("".join(parts))
            self.capture = None
            if not href:
                if self.provider == "azure" and tag == "button":
                    self.azure_categories.add(name)
                else:
                    self.category = name
            elif name and self.category:
                self.rows.append((name, self.category, href))


def slug(text):
    ascii_text = unicodedata.normalize("NFKD", text).encode("ascii", "ignore").decode().lower()
    return re.sub(r"[^a-z0-9]+", "-", ascii_text).strip("-")


def source_url(provider, href):
    parsed = urlsplit(urljoin(INDEXES[provider], href))
    if parsed.scheme == "https" and parsed.netloc in HOSTS[provider] and parsed.path != "/":
        return urlunsplit((parsed.scheme, parsed.netloc, parsed.path, "", ""))


def icon_index(rows):
    known = {row[0]: row[-1] for row in rows}
    by_name = defaultdict(set)
    for icon, provider, label, category, _, _, _ in rows:
        if provider not in INDEXES or icon.split(":", 1)[1].startswith(("resource-", "category-")):
            continue
        label = label.removeprefix(f"{category} - ").removeprefix("legacy ")
        by_name[(provider, slug(label))].add(icon)
    return known, by_name


def match_icon(provider, name, raw, explicit, known, by_name):
    if explicit:
        icon = f"{provider}:{explicit}"
        if icon not in known:
            raise ValueError(f"Missing packaged icon {icon} for {name}")
        return icon
    for candidate in (name, raw):
        matches = by_name[(provider, slug(candidate))]
        current = {icon for icon in matches if known[icon] != "legacy"}
        preferred = current or matches
        if len(preferred) == 1:
            return next(iter(preferred))


def indexed_products(provider, html, known, by_name):
    parser = ProductIndex(provider)
    parser.feed(html)
    entries = {}
    for raw, category, href in parser.rows:
        if raw.startswith(("All ", "View all ", "See all ", "Choosing an ")) or raw in EXCLUDED.get(provider, ()):
            continue
        url = SOURCE_OVERRIDES.get((provider, raw)) or source_url(provider, href)
        if not url:
            continue
        name = ABBREVIATION.sub("", raw)
        abbreviation = ABBREVIATION.search(raw)
        original = name
        if provider in PREFIXES and not name.startswith(BRANDS):
            name = f"{PREFIXES[provider]} {name}"
        short_name = name.removeprefix(f"{PREFIXES.get(provider)} ")
        key, name, aliases, explicit = OVERRIDES.get((provider, name), OVERRIDES.get(
            (provider, original), (slug(short_name), name, [original] if original != name else [], None)))
        key = f"{provider}:{key}"
        abbreviations = [abbreviation[1]] if abbreviation else []
        aliases = list(dict.fromkeys([*aliases, raw, *abbreviations]))
        item = {"id": key, "provider": provider, "name": name, "aliases": [alias for alias in aliases if alias != name],
                "category": category, "source": url}
        if icon := match_icon(provider, name, original, explicit or ICON_OVERRIDES.get((provider, name)), known, by_name):
            item["icon"] = icon
        previous = entries.setdefault(key, item)
        if previous["name"] != name:
            raise ValueError(f"Conflicting product ID {key}: {previous['name']} and {name}")

    if len(entries) < 50:
        raise ValueError(f"Unexpectedly few services ({len(entries)}) extracted from {provider}; check the index markup")
    return list(entries.values())


def read_index(provider, directory):
    if directory:
        return (directory / f"catalog-{provider}.html").read_text(encoding="utf-8")
    request = Request(INDEXES[provider], headers={"User-Agent": "VoiceBridgeCatalog/1.0"})
    with urlopen(request, timeout=30) as result:
        return result.read().decode("utf-8")


def main():
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("--from-directory", type=Path, help="use saved official pages named catalog-<provider>.html")
    cli.add_argument("--check", action="store_true", help="compare parsed data to the committed snapshot")
    args = cli.parse_args()
    known, by_name = icon_index(json.loads((SRC / "boardIconCatalog.json").read_text(encoding="utf-8")))
    items = [item for provider in INDEXES for item in indexed_products(provider, read_index(provider, args.from_directory), known, by_name)]
    items.sort(key=lambda item: item["id"])
    content = "[\n" + ",\n".join("  " + json.dumps(item, ensure_ascii=False) for item in items) + "\n]\n"
    if args.check:
        if OUTPUT.read_text(encoding="utf-8") != content:
            raise SystemExit("The cloud service snapshot differs from the selected official indexes.")
    else:
        OUTPUT.write_text(content, encoding="utf-8")
    print(dict(Counter(item["provider"] for item in items)))


if __name__ == "__main__":
    main()
