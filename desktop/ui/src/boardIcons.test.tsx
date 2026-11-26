import { expect, test } from "vitest";
import { boardIconSuggestions, catalogVoiceService, findBoardIcon, iconInfo, iconOptionLabel, iconSearchCandidates, normalizeOciSpeech, resolveDiagramIcon, spokenVoiceService } from "./boardIcons";

test.each([
  ["OCI Document Understandding", "oci:document-understanding"],
  ["AWS Lambdda", "aws:aws-lambda"],
  ["Azure Event Hubbs", "azure:event-hubs"],
  ["Google Cloud Bigquerry", "gcp:bigquery"],
])("recovers %s inside its provider and picks the packaged icon", (name, icon) => {
  expect(spokenVoiceService(name)?.icon).toBe(icon);
});

test("shared service names need provider evidence and version numbers stay exact", () => {
  expect(spokenVoiceService("Functons")).toBeNull();
  expect(spokenVoiceService("Functons", "oci")?.icon).toBe("oci:functions");
  expect(spokenVoiceService("Functons", "azure")).toMatchObject({ id: "azure:functions", icon: "azure:function-apps" });
  expect(spokenVoiceService("Azure Functons", "oci")?.provider).toBe("azure");
  expect(spokenVoiceService("Azure Data Lake Storage Gen9")).toBeUndefined();
});

test.each([
  ["OCI Object Storage crudo", "oci:object-storage"], ["Oracle AI Data Platform", "oci:ai-data-platform"],
  ["OCI Object Storage para archivos", "oci:object-storage"], ["OCI Object Storage 2", "oci:object-storage"],
  ["Amazon S3 for uploads", "aws:amazon-simple-storage-service"],
  ["Object Storage de Oracle", "oci:object-storage"], ["OSI Function", "oci:functions"],
  ["Document Undestanding de OSI", "oci:document-understanding"],
  ["OAC", "oci:analytics-cloud"], ["Oracle Analytics Cloud", "oci:analytics-cloud"], ["O A C", "oci:analytics-cloud"],
  ["Autonomous AI Lakehouse", "oci:data-lakehouse"], ["Oracle AI Lakehouse", "oci:data-lakehouse"],
  ["lakehouse autónomo de IA", "oci:data-lakehouse"],
  ["Amazon SQS", "aws:amazon-simple-queue-service"], ["AWS Lambda", "aws:aws-lambda"],
  ["Azure Event Hubs", "azure:event-hubs"], ["Azure Stream Analytics", "azure:stream-analytics-jobs"],
  ["Azure SQL Database", "azure:sql-database"], ["Google Cloud Pub/Sub", "gcp:legacy-pubsub"],
  ["Google Cloud Dataflow", "gcp:legacy-dataflow"], ["BigQuery", "gcp:bigquery"],
  ["PostgreSQL local", "skill-icons:postgresql"], ["Apache Kafka", "skill-icons:kafka"],
  ["Snowflake", "skill-icons:snowflake"], ["Debezium", "commonhaus:debezium"],
])("the packaged icon for %s can be found offline", (query, expected) => {
  const icon = findBoardIcon(query)!;
  expect(icon).toBe(expected);
  expect(iconInfo(icon).src).toMatch(/board-icons\/catalog\/.*\.svg$/);
  expect(findBoardIcon(iconOptionLabel(icon))).toBe(icon);
});

test("named providers cannot borrow another cloud or a similar incompatible icon", () => {
  expect(resolveDiagramIcon("Amazon SQS", "storage")).toBe("aws:amazon-simple-queue-service");
  expect(resolveDiagramIcon("Snowflake (conector de ingesta)", null)).toBe("skill-icons:snowflake");
  expect(resolveDiagramIcon("Debezium (conector)", "skill-icons:apache")).toBe("commonhaus:debezium");
  expect(resolveDiagramIcon("Azure Data Lake Storage Gen2", "azure:data-lake-storage-gen1")).toBe("lucide:hard-drive");
  expect(resolveDiagramIcon("Object Storage para archivos", null)).toBe("lucide:hard-drive");
  const choices = iconSearchCandidates("Necesito una cola de mensajes de AWS");
  expect(choices).toContain("aws:amazon-simple-queue-service");
  expect(choices.every(id => id.startsWith("aws:"))).toBe(true);
  expect(boardIconSuggestions("Guardo los datos en BigQuery y más tarde uso Snowflake", 24))
    .toEqual(expect.arrayContaining(["gcp:bigquery", "skill-icons:snowflake"]));
  expect(boardIconSuggestions("AIDP, OCI Object Storage y Autonomous AI Lakehouse en la región de Chicago", 24))
    .toEqual(expect.arrayContaining(["oci:ai-data-platform", "oci:object-storage", "oci:data-lakehouse"]));
  expect(resolveDiagramIcon("Autonomous AI Lakehouse", "lucide:component")).toBe("oci:data-lakehouse");
});

test("dictation normalizes OCI service names without renaming the OSI networking model", () => {
  const narration = "Conecta Object Storage de Oracle con Document Understanding de OSI y OCI Function.";
  expect(normalizeOciSpeech(narration)).toBe("Conecta OCI Object Storage con OCI Document Understanding y OCI Functions.");
  expect(boardIconSuggestions(narration, 24)).toEqual(expect.arrayContaining([
    "oci:object-storage", "oci:document-understanding", "oci:functions",
  ]));
  expect(normalizeOciSpeech("Explica el modelo OSI y usa AWS Lambda.")).toBe("Explica el modelo OSI y usa AWS Lambda.");
  expect(findBoardIcon("Object Storage")).toBe("lucide:hard-drive");
});

test("the service catalog resolves short aliases, preserves cloud context, and separates names from artwork", () => {
  expect(catalogVoiceService("S3")).toMatchObject({ name: "Amazon S3", icon: "aws:amazon-simple-storage-service" });
  expect(catalogVoiceService("Managed Service for Apache Spark")).toMatchObject({
    name: "Managed Service for Apache Spark", provider: "gcp", icon: "lucide:component",
  });
  expect(catalogVoiceService("Functions")).toBeUndefined();
  expect(findBoardIcon("Functions")).toBeUndefined();
  expect(iconSearchCandidates("Functions")).toEqual([]);
  expect(catalogVoiceService("Object Storage")).toBeUndefined();
  expect(catalogVoiceService("Functions", "oci")?.name).toBe("OCI Functions");
  expect(catalogVoiceService("Functions", "azure")?.name).toBe("Azure Functions");
  expect(findBoardIcon("Object Storage")).toBe("lucide:hard-drive");
});
