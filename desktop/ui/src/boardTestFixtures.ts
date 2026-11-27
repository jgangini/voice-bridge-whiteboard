import { emptyDiagram, type Diagram } from "./boardDocument";

export const legacyServiceDiagram: Diagram = {
  ...emptyDiagram,
  cards: [{ id: "aidp", at: { x: .27, y: .5 } }, { id: "storage", at: { x: .73, y: .5 } }],
  arrow: { from: "aidp", to: "storage" },
};
