// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  Badge,
  Card,
  CardAction,
  CardContent,
  CardHeader,
  CardTitle,
  cn,
  HStack,
  Switch,
  Table,
  Tbody,
  Td,
  Tfoot,
  Th,
  Thead,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
  Tr,
  useDisclosure,
  VStack
} from "@carbon/react";
import { formatDurationHours } from "@carbon/utils/duration";
import { Trans } from "@lingui/react/macro";
import { LuClock, LuInfo } from "react-icons/lu";
import { useParams } from "react-router";
import { MethodItemTypeIcon, TimeTypeIcon } from "~/components";
import { Enumerable } from "~/components/Enumerable";
import Money from "~/components/Money";
import { useBaseCurrency } from "~/hooks";
import type { Costs } from "../../types";
import { CostRowLabel, costRowLabelCellClass } from "./CostRowLabel";

const QuoteLineCosting = ({
  quantities,
  getLineCosts,
  unitPricePrecision
}: {
  quantities: number[];
  getLineCosts: (quantity: number) => Costs;
  unitPricePrecision: number;
}) => {
  const { quoteId, lineId } = useParams();
  if (!quoteId) throw new Error("Could not find quoteId");
  if (!lineId) throw new Error("Could not find lineId");

  const quantityCosts = quantities.map((quantity) => ({
    quantity,
    costs: getLineCosts(quantity)
  }));

  const baseCurrency = useBaseCurrency();
  const detailsDisclosure = useDisclosure();

  return (
    <Card>
      <HStack className="justify-between items-start">
        <CardHeader>
          <CardTitle>
            <Trans>Costing</Trans>
          </CardTitle>
        </CardHeader>
        <CardAction>
          <div className="flex items-center space-x-2 py-2">
            <Switch
              variant="small"
              checked={detailsDisclosure.isOpen}
              onCheckedChange={detailsDisclosure.onToggle}
              id="cost-details"
            />
            <label className="text-sm" htmlFor="cost-details">
              <Trans>Show Details</Trans>
            </label>
          </div>
        </CardAction>
      </HStack>
      <CardContent>
        <Table className="[&_td]:whitespace-nowrap [&_td]:tabular-nums">
          <Thead>
            <Tr>
              <Th className={costRowLabelCellClass} />
              {quantities.map((quantity) => (
                <Th
                  key={quantity.toString()}
                  className="min-w-[140px] tabular-nums"
                >
                  {quantity}
                </Th>
              ))}
            </Tr>
          </Thead>
          <Tbody>
            <Tr>
              <Td className={costRowLabelCellClass}>
                <CostRowLabel
                  badge={<Enumerable value="Material" />}
                  label={<Trans>Total Material Cost</Trans>}
                />
              </Td>
              {quantityCosts.map(({ quantity, costs }, index) => {
                const totalMaterialCost =
                  costs.materialCost +
                  costs.partCost +
                  costs.toolCost +
                  costs.consumableCost +
                  costs.serviceCost;

                return (
                  <Td key={quantity.toString()}>
                    <VStack spacing={0}>
                      <span>
                        {totalMaterialCost ? (
                          <Money
                            value={totalMaterialCost}
                            currency={baseCurrency}
                          />
                        ) : (
                          <Money value={0} currency={baseCurrency} />
                        )}
                      </span>
                      <span className="text-muted-foreground text-xs">
                        {totalMaterialCost && quantity > 0 ? (
                          <Money
                            value={totalMaterialCost / quantity}
                            currency={baseCurrency}
                            rate
                            decimalPlaces={unitPricePrecision}
                          />
                        ) : (
                          <Money
                            value={0}
                            currency={baseCurrency}
                            rate
                            decimalPlaces={unitPricePrecision}
                          />
                        )}
                      </span>
                    </VStack>
                  </Td>
                );
              })}
            </Tr>
            {detailsDisclosure.isOpen && (
              <>
                <Tr>
                  <Td className={cn(costRowLabelCellClass, "pl-10")}>
                    <CostRowLabel
                      badge={
                        <Badge variant="secondary">
                          <MethodItemTypeIcon type="Part" />
                        </Badge>
                      }
                      label={<Trans>Part Cost</Trans>}
                      info={
                        <Tooltip>
                          <TooltipTrigger>
                            <LuInfo className="w-4 h-4" />
                          </TooltipTrigger>
                          <TooltipContent>
                            <Trans>Includes bought and picked parts</Trans>
                          </TooltipContent>
                        </Tooltip>
                      }
                    />
                  </Td>
                  {quantityCosts.map(({ quantity, costs }) => {
                    return (
                      <Td key={quantity.toString()}>
                        <VStack spacing={0}>
                          <span>
                            {costs.partCost ? (
                              <Money
                                value={costs.partCost}
                                currency={baseCurrency}
                              />
                            ) : (
                              <Money value={0} currency={baseCurrency} />
                            )}
                          </span>
                          <span className="text-muted-foreground text-xs">
                            {costs.partCost && quantity > 0 ? (
                              <Money
                                value={costs.partCost / quantity}
                                currency={baseCurrency}
                                rate
                                decimalPlaces={unitPricePrecision}
                              />
                            ) : (
                              <Money
                                value={0}
                                currency={baseCurrency}
                                rate
                                decimalPlaces={unitPricePrecision}
                              />
                            )}
                          </span>
                        </VStack>
                      </Td>
                    );
                  })}
                </Tr>
                <Tr>
                  <Td className={cn(costRowLabelCellClass, "pl-10")}>
                    <CostRowLabel
                      badge={
                        <Badge variant="secondary">
                          <MethodItemTypeIcon type="Material" />
                        </Badge>
                      }
                      label={<Trans>Material Cost</Trans>}
                    />
                  </Td>
                  {quantityCosts.map(({ quantity, costs }) => {
                    return (
                      <Td key={quantity.toString()}>
                        <VStack spacing={0}>
                          <span>
                            {costs.materialCost ? (
                              <Money
                                value={costs.materialCost}
                                currency={baseCurrency}
                              />
                            ) : (
                              <Money value={0} currency={baseCurrency} />
                            )}
                          </span>
                          <span className="text-muted-foreground text-xs">
                            {costs.materialCost && quantity > 0 ? (
                              <Money
                                value={costs.materialCost / quantity}
                                currency={baseCurrency}
                                rate
                                decimalPlaces={unitPricePrecision}
                              />
                            ) : (
                              <Money
                                value={0}
                                currency={baseCurrency}
                                rate
                                decimalPlaces={unitPricePrecision}
                              />
                            )}
                          </span>
                        </VStack>
                      </Td>
                    );
                  })}
                </Tr>
                <Tr>
                  <Td className={cn(costRowLabelCellClass, "pl-10")}>
                    <CostRowLabel
                      badge={
                        <Badge variant="secondary">
                          <MethodItemTypeIcon type="Tool" />
                        </Badge>
                      }
                      label={<Trans>Tooling Cost</Trans>}
                    />
                  </Td>
                  {quantityCosts.map(({ quantity, costs }) => {
                    return (
                      <Td key={quantity.toString()}>
                        <VStack spacing={0}>
                          <span>
                            {costs.toolCost ? (
                              <Money
                                value={costs.toolCost}
                                currency={baseCurrency}
                              />
                            ) : (
                              <Money value={0} currency={baseCurrency} />
                            )}
                          </span>
                          <span className="text-muted-foreground text-xs">
                            {costs.toolCost && quantity > 0 ? (
                              <Money
                                value={costs.toolCost / quantity}
                                currency={baseCurrency}
                                rate
                                decimalPlaces={unitPricePrecision}
                              />
                            ) : (
                              <Money
                                value={0}
                                currency={baseCurrency}
                                rate
                                decimalPlaces={unitPricePrecision}
                              />
                            )}
                          </span>
                        </VStack>
                      </Td>
                    );
                  })}
                </Tr>
                <Tr>
                  <Td className={cn(costRowLabelCellClass, "pl-10")}>
                    <CostRowLabel
                      badge={
                        <Badge variant="secondary">
                          <MethodItemTypeIcon type="Consumable" />
                        </Badge>
                      }
                      label={<Trans>Consumable Cost</Trans>}
                    />
                  </Td>
                  {quantityCosts.map(({ quantity, costs }) => {
                    return (
                      <Td key={quantity.toString()}>
                        <VStack spacing={0}>
                          <span>
                            {costs.consumableCost ? (
                              <Money
                                value={costs.consumableCost}
                                currency={baseCurrency}
                              />
                            ) : (
                              <Money value={0} currency={baseCurrency} />
                            )}
                          </span>
                          <span className="text-muted-foreground text-xs">
                            {costs.consumableCost && quantity > 0 ? (
                              <Money
                                value={costs.consumableCost / quantity}
                                currency={baseCurrency}
                                rate
                                decimalPlaces={unitPricePrecision}
                              />
                            ) : (
                              <Money
                                value={0}
                                currency={baseCurrency}
                                rate
                                decimalPlaces={unitPricePrecision}
                              />
                            )}
                          </span>
                        </VStack>
                      </Td>
                    );
                  })}
                </Tr>
                {/* <Tr>
                  <Td className={cn(costRowLabelCellClass, "pl-10")}>
<CostRowLabel badge={<Badge variant="secondary"><MethodItemTypeIcon type="Service" /></Badge>} label={<Trans>Service Cost</Trans>} />
</Td>
                  {quantityCosts.map(({ quantity, costs }) => {
                    return (
                      <Td key={quantity.toString()}>
                        <VStack spacing={0}>
                          <span>
                            {costs.serviceCost
                              ? formatter.format(costs.serviceCost)
                              : formatter.format(0)}
                          </span>
                          <span className="text-muted-foreground text-xs">
                            {costs.serviceCost && quantity > 0
                              ? unitCostFormatter.format(
                                  costs.serviceCost / quantity
                                )
                              : unitCostFormatter.format(0)}
                          </span>
                        </VStack>
                      </Td>
                    );
                  })}
                </Tr> */}
              </>
            )}
            <Tr>
              <Td className={costRowLabelCellClass}>
                <CostRowLabel
                  badge={<Enumerable value="Direct" />}
                  label={<Trans>Total Direct Cost</Trans>}
                />
              </Td>
              {quantityCosts.map(({ quantity, costs }, index) => {
                const totalDirectCost =
                  (costs.laborCost ?? 0) + (costs.machineCost ?? 0);
                return (
                  <Td key={quantity.toString()}>
                    <VStack spacing={0}>
                      <span>
                        <Money
                          value={totalDirectCost}
                          currency={baseCurrency}
                        />
                      </span>
                      <span className="text-muted-foreground text-xs">
                        {totalDirectCost && quantity > 0 ? (
                          <Money
                            value={totalDirectCost / quantity}
                            currency={baseCurrency}
                            rate
                            decimalPlaces={unitPricePrecision}
                          />
                        ) : (
                          <Money
                            value={0}
                            currency={baseCurrency}
                            rate
                            decimalPlaces={unitPricePrecision}
                          />
                        )}
                      </span>
                    </VStack>
                  </Td>
                );
              })}
            </Tr>

            {detailsDisclosure.isOpen && (
              <>
                <Tr>
                  <Td className={cn(costRowLabelCellClass, "pl-10")}>
                    <CostRowLabel
                      badge={
                        <Badge variant="secondary">
                          <TimeTypeIcon type="Labor" />
                        </Badge>
                      }
                      label={<Trans>Labor Costs</Trans>}
                    />
                  </Td>
                  {quantityCosts.map(({ quantity, costs }) => {
                    return (
                      <Td key={quantity.toString()}>
                        <VStack spacing={0}>
                          <span>
                            {costs.laborCost ? (
                              <Money
                                value={costs.laborCost}
                                currency={baseCurrency}
                              />
                            ) : (
                              <Money value={0} currency={baseCurrency} />
                            )}
                          </span>
                          <span className="text-muted-foreground text-xs">
                            {costs.laborCost && quantity > 0 ? (
                              <Money
                                value={costs.laborCost / quantity}
                                currency={baseCurrency}
                                rate
                                decimalPlaces={unitPricePrecision}
                              />
                            ) : (
                              <Money
                                value={0}
                                currency={baseCurrency}
                                rate
                                decimalPlaces={unitPricePrecision}
                              />
                            )}
                          </span>
                        </VStack>
                      </Td>
                    );
                  })}
                </Tr>
                <Tr>
                  <Td className={cn(costRowLabelCellClass, "pl-14")}>
                    <CostRowLabel
                      badge={
                        <Badge variant="secondary">
                          <LuClock />
                        </Badge>
                      }
                      label={<Trans>Labor Hours</Trans>}
                    />
                  </Td>
                  {quantityCosts.map(({ quantity, costs }) => {
                    const laborHours =
                      (costs.laborHours ?? 0) + (costs.setupHours ?? 0);
                    return (
                      <Td key={quantity.toString()}>
                        <VStack spacing={0}>
                          <span>{formatDurationHours(laborHours)}</span>
                          <span className="text-muted-foreground text-xs">
                            {laborHours && quantity > 0
                              ? formatDurationHours(laborHours / quantity)
                              : formatDurationHours(0)}
                          </span>
                        </VStack>
                      </Td>
                    );
                  })}
                </Tr>
                <Tr>
                  <Td className={cn(costRowLabelCellClass, "pl-10")}>
                    <CostRowLabel
                      badge={
                        <Badge variant="secondary">
                          <TimeTypeIcon type="Machine" />
                        </Badge>
                      }
                      label={<Trans>Machine Costs</Trans>}
                    />
                  </Td>
                  {quantityCosts.map(({ quantity, costs }) => {
                    return (
                      <Td key={quantity.toString()}>
                        <VStack spacing={0}>
                          <span>
                            {costs.machineCost ? (
                              <Money
                                value={costs.machineCost}
                                currency={baseCurrency}
                              />
                            ) : (
                              <Money value={0} currency={baseCurrency} />
                            )}
                          </span>
                          <span className="text-muted-foreground text-xs">
                            {costs.machineCost && quantity > 0 ? (
                              <Money
                                value={costs.machineCost / quantity}
                                currency={baseCurrency}
                                rate
                                decimalPlaces={unitPricePrecision}
                              />
                            ) : (
                              <Money
                                value={0}
                                currency={baseCurrency}
                                rate
                                decimalPlaces={unitPricePrecision}
                              />
                            )}
                          </span>
                        </VStack>
                      </Td>
                    );
                  })}
                </Tr>
                <Tr>
                  <Td className={cn(costRowLabelCellClass, "pl-14")}>
                    <CostRowLabel
                      badge={
                        <Badge variant="secondary">
                          <LuClock />
                        </Badge>
                      }
                      label={<Trans>Machine Hours</Trans>}
                    />
                  </Td>
                  {quantityCosts.map(({ quantity, costs }) => {
                    const machineHours = costs.machineHours ?? 0;
                    return (
                      <Td key={quantity.toString()}>
                        <VStack spacing={0}>
                          <span>{formatDurationHours(machineHours)}</span>
                          <span className="text-muted-foreground text-xs">
                            {machineHours && quantity > 0
                              ? formatDurationHours(machineHours / quantity)
                              : formatDurationHours(0)}
                          </span>
                        </VStack>
                      </Td>
                    );
                  })}
                </Tr>
              </>
            )}
            <Tr>
              <Td className={costRowLabelCellClass}>
                <CostRowLabel
                  badge={<Enumerable value="Indirect" />}
                  label={<Trans>Total Indirect Cost</Trans>}
                />
              </Td>
              {quantityCosts.map(({ quantity, costs }, index) => {
                return (
                  <Td key={quantity.toString()}>
                    <VStack spacing={0}>
                      <span>
                        {costs.overheadCost ? (
                          <Money
                            value={costs.overheadCost}
                            currency={baseCurrency}
                          />
                        ) : (
                          <Money value={0} currency={baseCurrency} />
                        )}
                      </span>
                      <span className="text-muted-foreground text-xs">
                        {costs.overheadCost && quantity > 0 ? (
                          <Money
                            value={costs.overheadCost / quantity}
                            currency={baseCurrency}
                            rate
                            decimalPlaces={unitPricePrecision}
                          />
                        ) : (
                          <Money
                            value={0}
                            currency={baseCurrency}
                            rate
                            decimalPlaces={unitPricePrecision}
                          />
                        )}
                      </span>
                    </VStack>
                  </Td>
                );
              })}
            </Tr>
            <Tr>
              <Td className={costRowLabelCellClass}>
                <CostRowLabel
                  badge={<Enumerable value="Outside" />}
                  label={<Trans>Total Outside Cost</Trans>}
                />
              </Td>
              {quantityCosts.map(({ quantity, costs }) => {
                return (
                  <Td key={quantity.toString()}>
                    <VStack spacing={0}>
                      <span>
                        {costs.outsideCost ? (
                          <Money
                            value={costs.outsideCost}
                            currency={baseCurrency}
                          />
                        ) : (
                          <Money value={0} currency={baseCurrency} />
                        )}
                      </span>
                      <span className="text-muted-foreground text-xs">
                        {costs.outsideCost && quantity > 0 ? (
                          <Money
                            value={costs.outsideCost / quantity}
                            currency={baseCurrency}
                            rate
                            decimalPlaces={unitPricePrecision}
                          />
                        ) : (
                          <Money
                            value={0}
                            currency={baseCurrency}
                            rate
                            decimalPlaces={unitPricePrecision}
                          />
                        )}
                      </span>
                    </VStack>
                  </Td>
                );
              })}
            </Tr>

            <Tr className="font-bold ">
              <Td className={costRowLabelCellClass}>
                <CostRowLabel label={<Trans>Total Estimated Cost</Trans>} />
              </Td>
              {quantityCosts.map(({ quantity, costs }) => {
                const totalCost =
                  costs.consumableCost +
                  costs.laborCost +
                  costs.machineCost +
                  costs.materialCost +
                  costs.outsideCost +
                  costs.overheadCost +
                  costs.partCost +
                  costs.serviceCost +
                  costs.toolCost;
                return (
                  <Td key={quantity.toString()}>
                    <VStack spacing={0}>
                      <span>
                        {totalCost ? (
                          <Money value={totalCost} currency={baseCurrency} />
                        ) : (
                          <Money value={0} currency={baseCurrency} />
                        )}
                      </span>
                      <span className="text-muted-foreground text-xs">
                        {totalCost && quantity > 0 ? (
                          <Money
                            value={totalCost / quantity}
                            currency={baseCurrency}
                            rate
                            decimalPlaces={unitPricePrecision}
                          />
                        ) : (
                          <Money
                            value={0}
                            currency={baseCurrency}
                            rate
                            decimalPlaces={unitPricePrecision}
                          />
                        )}
                      </span>
                    </VStack>
                  </Td>
                );
              })}
            </Tr>
          </Tbody>
          <Tfoot>
            {/* <Tr className="font-bold">
              <Td className={costRowLabelCellClass} />
              {quantityCosts.map(({ quantity }) => (
                <Td key={quantity} >
                  <Button variant="secondary">Add</Button>
                </Td>
              ))}
            </Tr> */}
          </Tfoot>
        </Table>
      </CardContent>
    </Card>
  );
};

export default QuoteLineCosting;
