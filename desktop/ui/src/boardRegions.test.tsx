import { expect, test } from "vitest";
import { canPlanBoardLocation, findBoardLocation, sameBoardLocation } from "./boardRegions";

test.each([
  ["región de Ashburn", "OCI", "us-ashburn-1", "region"],
  ["región us east 1", "AWS", "us-east-1", "region"],
  ["zona use1-az1", "AWS", "use1-az1", "zone"],
  ["region East US", "Azure", "eastus", "region"],
  ["zona us central 1 a", "Google Cloud", "us-central1-a", "zone"],
])("resolves %s by its published name or identifier", (label, provider, id, kind) => {
  expect(findBoardLocation(label, provider)?.[1]).toBe(id);
  expect(findBoardLocation(label, provider)?.[3]).toBe(kind);
});

test("the model cannot choose a cloud, correct an uncertain spelling, or pick an invented zone", () => {
  expect(findBoardLocation("Frankfurt", "")).toBeUndefined();
  expect(findBoardLocation("Frankfurt", "AWS")?.[0]).toBe("aws");
  expect(canPlanBoardLocation("Region Frankfurt (eu-central-1)", "Put it in the Frankfurt region", [])).toBe(false);
  expect(canPlanBoardLocation("Region Frankfurt (eu-central-1)", "Put it in the AWS Frankfurt region", [])).toBe(true);
  expect(canPlanBoardLocation("Región de Ashburn", "Agrúpalos en la región de Anschburg", [])).toBe(false);
  expect(canPlanBoardLocation("Zona us-central1-z", "Use zone us-central1-z in GCP", [])).toBe(false);
  expect(findBoardLocation("zona eastus", "Azure")).toBeUndefined();
  expect(sameBoardLocation("Región de Ashburn (us-ashburn-1)", "us-ashburn-1")).toBe(true);
});
