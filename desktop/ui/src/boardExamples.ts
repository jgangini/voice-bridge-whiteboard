import { applyAssistantPlan } from "./boardAssistantPlan";
import type { BoardIcon } from "./boardIcons";
import { emptyDiagram } from "./boardDocument";
import type { BoardAssistResult } from "./bridge";

type Example = {
  nodes: [label: string, icon: BoardIcon | null][];
  edges: [from: number, to: number][];
};

const examples: Record<string, Example> = {
  oci: {
    nodes: [
      ["OCI Object Storage crudo", "oci:object-storage"],
      ["Oracle AI Data Platform", "oci:ai-data-platform"],
      ["OCI Object Storage curado", "oci:object-storage"],
    ],
    edges: [[0, 1], [1, 2]],
  },
  aws: {
    nodes: [
      ["Amazon API Gateway", "aws:amazon-api-gateway"], ["AWS Lambda", "aws:aws-lambda"],
      ["Amazon DynamoDB", "aws:amazon-dynamodb"], ["Amazon SQS", "aws:amazon-simple-queue-service"],
    ],
    edges: [[0, 1], [1, 2], [1, 3]],
  },
  azure: {
    nodes: [
      ["Azure Event Hubs", "azure:event-hubs"], ["Azure Stream Analytics", "azure:stream-analytics-jobs"],
      ["Azure Data Lake Storage Gen2", null], ["Azure SQL Database", "azure:sql-database"],
    ],
    edges: [[0, 1], [1, 2], [1, 3]],
  },
  gcp: {
    nodes: [
      ["Pub/Sub", "gcp:legacy-pubsub"], ["Dataflow", "gcp:legacy-dataflow"],
      ["BigQuery", "gcp:bigquery"], ["Looker", "gcp:looker"],
    ],
    edges: [[0, 1], [1, 2], [2, 3]],
  },
  hybrid: {
    nodes: [
      ["PostgreSQL local", "skill-icons:postgresql"], ["Debezium (conector)", "commonhaus:debezium"],
      ["Apache Kafka", "skill-icons:kafka"], ["Snowflake", "skill-icons:snowflake"],
    ],
    edges: [[0, 1], [1, 2], [2, 3]],
  },
};

export function boardExample(name: string) {
  if (!Object.hasOwn(examples, name)) return;
  const example = examples[name];
  const nodes = example.nodes.map(([label, icon]) => ({ label, icon }));
  const plan: BoardAssistResult = {
    icon: null,
    nodes,
    edges: example.edges.map(([from, to]) => ({ from: nodes[from].label, to: nodes[to].label })),
  };
  let id = 0;
  return applyAssistantPlan(emptyDiagram, plan, () => `example-${++id}`, undefined, true);
}
