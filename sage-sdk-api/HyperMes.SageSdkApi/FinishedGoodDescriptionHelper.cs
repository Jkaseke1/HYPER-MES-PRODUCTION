using System;
using System.Text.RegularExpressions;

namespace SDK_Test
{
    public static class FinishedGoodDescriptionHelper
    {
        private static readonly Regex HasWeightOrPackUnitRegex =
            new Regex(@"\b\d+(?:\.\d+)?\s*(?:kg|g|l|ml|ds)\b", RegexOptions.IgnoreCase | RegexOptions.Compiled);

        private static readonly Regex NonFeedCodePrefixRegex =
            new Regex(@"^(?:DOC|TF|WF|LH|STR|ASHO|ASH|NIL|BIO|CLE|VIR|BRE|LIM|NDC|IFR|CRA|PA[A-Z])", RegexOptions.IgnoreCase | RegexOptions.Compiled);

        private static readonly Regex FeedPackKgFromCodeRegex =
            new Regex(@"^[A-Z]{2,8}?(0?5|10|20|25|40|50)(?:-[A-Z0-9]+)?$", RegexOptions.Compiled);

        public static string ExtractPackSizeFromCode(string itemCode)
        {
            var code = (itemCode ?? "").Trim().ToUpperInvariant();
            if (string.IsNullOrWhiteSpace(code) || NonFeedCodePrefixRegex.IsMatch(code))
                return null;

            var match = FeedPackKgFromCodeRegex.Match(code);
            if (!match.Success) return null;

            int kg;
            if (!int.TryParse(match.Groups[1].Value, out kg) || kg <= 0)
                return null;

            return kg + "kg";
        }

        public static string Resolve(string requestedDescription, string finishedGoodCode, string sageStockDescription, int maxLength = 50)
        {
            var limit = maxLength > 0 ? maxLength : 50;
            var cleanRequested = (requestedDescription ?? "").Trim();
            var cleanSage = (sageStockDescription ?? "").Trim();
            var cleanCode = (finishedGoodCode ?? "").Trim().ToUpperInvariant();

            if (!string.IsNullOrWhiteSpace(cleanRequested) && HasWeightOrPackUnitRegex.IsMatch(cleanRequested))
            {
                return Fit(cleanRequested, limit);
            }

            if (!string.IsNullOrWhiteSpace(cleanSage) && HasWeightOrPackUnitRegex.IsMatch(cleanSage))
            {
                return Fit(cleanSage, limit);
            }

            var packLabel = ExtractPackSizeFromCode(cleanCode);
            var baseText = !string.IsNullOrWhiteSpace(cleanRequested)
                ? cleanRequested
                : (!string.IsNullOrWhiteSpace(cleanSage) ? cleanSage : cleanCode);

            if (string.IsNullOrWhiteSpace(packLabel))
                return Fit(baseText, limit);

            if (HasWeightOrPackUnitRegex.IsMatch(baseText))
                return Fit(baseText, limit);

            return FitWithSuffix(baseText, packLabel, limit);
        }

        private static string Fit(string text, int maxLength)
        {
            var clean = (text ?? "").Trim();
            return clean.Length <= maxLength ? clean : clean.Substring(0, maxLength).TrimEnd();
        }

        private static string FitWithSuffix(string baseText, string suffix, int maxLength)
        {
            var cleanBase = (baseText ?? "").Trim();
            var cleanSuffix = (suffix ?? "").Trim();
            if (string.IsNullOrWhiteSpace(cleanSuffix)) return Fit(cleanBase, maxLength);

            var combined = string.IsNullOrWhiteSpace(cleanBase) ? cleanSuffix : cleanBase + " " + cleanSuffix;
            if (combined.Length <= maxLength) return combined;

            var roomForBase = Math.Max(0, maxLength - cleanSuffix.Length - 1);
            if (roomForBase == 0) return Fit(cleanSuffix, maxLength);

            return cleanBase.Substring(0, roomForBase).TrimEnd() + " " + cleanSuffix;
        }
    }
}
