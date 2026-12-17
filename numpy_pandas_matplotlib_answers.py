# Model answers for numpy_pandas_matplotlib_exam.json.
# Each block is one coding question; verify-python-exam.mjs splits on the "# ===== Coding Question N" markers.

# ===== Coding Question 1
def normalize_columns(data):
    a = np.array(data, dtype=float)
    res = (a - a.mean(axis=0)) / a.std(axis=0)
    return np.round(res, 4).tolist()

# ===== Coding Question 2
def filter_scores(scores):
    a = np.array(scores)
    mask = (a >= 50) & (a < 90)
    return (a[mask].tolist(), np.where(mask)[0].tolist())

# ===== Coding Question 3
def analyze_marks(marks):
    a = np.array(marks)
    subject_averages = a.mean(axis=0)
    return (a.sum(axis=1).tolist(), subject_averages.tolist(), int(np.argmax(subject_averages)))

# ===== Coding Question 4
def clean_titanic(df):
    df = df.copy()
    missing_counts = {'Age': int(df['Age'].isna().sum()), 'Fare': int(df['Fare'].isna().sum())}
    df['Age'] = df.groupby('Pclass')['Age'].transform(lambda s: s.fillna(s.median()))
    df['Fare'] = df['Fare'].fillna(df['Fare'].median())
    group_size = df.groupby('Pclass')['Fare'].transform('size')
    df['FarePerPerson'] = (df['Fare'] / group_size).round(2)
    return (missing_counts, df['Age'].tolist(), df['FarePerPerson'].tolist())

# ===== Coding Question 5
def department_summary(df):
    summary = df.groupby('Department')['Salary'].agg(
        employee_count='count', average_salary='mean', median_salary='median', highest_salary='max')
    summary['average_salary'] = summary['average_salary'].round(2)
    summary['median_salary'] = summary['median_salary'].round(2)
    summary = summary.sort_values('average_salary', ascending=False)
    return summary.reset_index().values.tolist()

# ===== Coding Question 6
def customers_without_orders(customers, orders):
    merged = customers.merge(orders, on='CustomerID', how='left', indicator=True)
    merge_status = merged['_merge'].astype(str).tolist()
    names = merged.loc[merged['_merge'] == 'left_only', 'Name'].tolist()
    return (merge_status, names)

# ===== Coding Question 7
def sales_pivot(df):
    table = pd.pivot_table(df, values='Sales', index='Region', columns='Quarter', aggfunc='sum', fill_value=0)
    return table.astype(int).to_dict('index')

# ===== Coding Question 8
def sales_profit_plot(df):
    fig, axes = plt.subplots(2, 1, sharex=True)
    axes[0].plot(df['Date'], df['Sales'])
    axes[0].set_title('Sales Over Time')
    axes[0].set_ylabel('Sales')
    axes[0].grid(True)
    axes[1].plot(df['Date'], df['Profit'])
    axes[1].set_title('Profit Over Time')
    axes[1].set_ylabel('Profit')
    axes[1].set_xlabel('Date')
    axes[1].grid(True)
    titles = [ax.get_title() for ax in axes]
    ylabels = [ax.get_ylabel() for ax in axes]
    count = len(fig.axes)
    plt.close(fig)
    return (count, titles, ylabels)

# ===== Coding Question 9
def age_fare_scatter(df):
    fig, ax = plt.subplots()
    points = ax.scatter(df['Age'], df['Fare'], c=df['Survived'], cmap='viridis')
    fig.colorbar(points, ax=ax)
    top = df['Fare'].idxmax()
    age = float(df.loc[top, 'Age'])
    fare = float(df.loc[top, 'Fare'])
    ax.annotate('Highest fare', xy=(age, fare), xytext=(age, fare), arrowprops={'arrowstyle': '->'})
    ax.set_xlabel('Age')
    ax.set_ylabel('Fare')
    count = len(fig.axes)
    plt.close(fig)
    return (count, 'Highest fare', [age, fare])

# ===== Coding Question 10
def save_age_histogram(age):
    data = age.dropna()
    fig, ax = plt.subplots()
    ax.hist(data, bins=20)
    ax.set_title('Age Distribution')
    ax.set_xlabel('Age')
    ax.set_ylabel('Number of passengers')
    fig.savefig('age_distribution.png', dpi=300)
    plt.close(fig)
    return (len(ax.patches), os.path.exists('age_distribution.png'), plt.fignum_exists(fig.number))
