import { rereadBusinessAfterCategoryChange } from "./business-facts-job";
import { rereadAfterCategoryChange } from "./property-facts-job";

/** After a user changed the category: queues what has to be read again, for rented properties and farms. */
export async function rereadFactsAfterCategoryChange(documentIds: readonly number[]): Promise<number> {
  return (await rereadAfterCategoryChange(documentIds)) + (await rereadBusinessAfterCategoryChange(documentIds));
}
