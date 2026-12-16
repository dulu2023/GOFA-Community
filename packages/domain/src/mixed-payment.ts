export type MixedPaymentPrice = {
  creditPrice: number;
  credentialPrice: number;
};

export type MixedPaymentQuote = {
  creditsDue: number;
  credentialsDue: number;
};

function requireNonNegativeSafeInteger(value: number, label: string): void {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new RangeError(`${label} must be a non-negative safe integer`);
  }
}

export function quoteMixedPayment(
  price: MixedPaymentPrice,
  credentialsUsed: number
): MixedPaymentQuote {
  requireNonNegativeSafeInteger(price.creditPrice, "Credit price");
  if (!Number.isSafeInteger(price.credentialPrice) || price.credentialPrice < 0) {
    throw new RangeError("Credential price must be a non-negative safe integer");
  }
  requireNonNegativeSafeInteger(credentialsUsed, "Credentials used");
  if (price.credentialPrice === 0) {
    if (credentialsUsed !== 0) {
      throw new RangeError("Credentials cannot be used for a credit-only price");
    }
    return { creditsDue: price.creditPrice, credentialsDue: 0 };
  }
  if (credentialsUsed > price.credentialPrice) {
    throw new RangeError("Credentials used cannot exceed the credential price");
  }

  const remainingCredentials = BigInt(price.credentialPrice - credentialsUsed);
  const credentialPrice = BigInt(price.credentialPrice);
  const creditsDue = Number(
    (BigInt(price.creditPrice) * remainingCredentials + credentialPrice - 1n) / credentialPrice
  );
  return { creditsDue, credentialsDue: credentialsUsed };
}
