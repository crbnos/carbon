// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  Avatar,
  AvatarGroup,
  HStack,
  IconButton,
  Input as InputBase,
  InputGroup,
  InputLeftElement,
  InputRightElement,
  Spinner
} from "@carbon/react";
import { useLingui } from "@lingui/react/macro";
import { LuX } from "react-icons/lu";
import useUserSelectContext from "~/components/Selectors/UserSelect/provider";

const Input = () => {
  const { t } = useLingui();
  const {
    aria: { inputProps },
    innerProps: {
      "aria-label": ariaLabel,
      disabled,
      id,
      isMulti,
      label,
      placeholder,
      readOnly
    },
    inputValue,
    loading,
    refs: { inputRef },
    onClearInput,
    onInputBlur,
    onInputChange,
    onInputFocus
  } = useUserSelectContext();
  // A combobox takes no name from its value. With an `id`, a field's
  // `<label htmlFor>` names it; otherwise name it here.
  const inputLabel =
    ariaLabel ??
    label ??
    (id ? undefined : isMulti ? t`Select users` : t`Select user`);

  return (
    <InputGroup>
      {!readOnly &&
        (isMulti ? (
          <InputLeftElement>
            <AvatarGroup size="xs" limit={2}>
              <Avatar size="xs" />
              <Avatar size="xs" />
            </AvatarGroup>
          </InputLeftElement>
        ) : (
          <InputLeftElement>
            <Avatar size="xs" />
          </InputLeftElement>
        ))}

      <InputBase
        {...inputProps}
        id={id}
        aria-label={inputLabel}
        isReadOnly={disabled || readOnly}
        isDisabled={disabled || readOnly}
        onBlur={onInputBlur}
        onChange={onInputChange}
        onFocus={readOnly || disabled ? undefined : onInputFocus}
        placeholder={placeholder}
        spellCheck="false"
        ref={inputRef}
        type="text"
        value={inputValue}
      />
      {!readOnly && !disabled && (
        <InputRightElement>
          <HStack spacing={1}>
            {loading && <Spinner />}
            {!loading && !disabled && inputValue.length > 0 && (
              <IconButton
                aria-label={t`Clear search query`}
                icon={<LuX />}
                onClick={onClearInput}
                variant="ghost"
              />
            )}
          </HStack>
        </InputRightElement>
      )}
    </InputGroup>
  );
};

export default Input;
